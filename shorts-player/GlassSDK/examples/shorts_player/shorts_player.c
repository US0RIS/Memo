/* Source Shorts Player: receives a live GSV1 stream from the phone, presents frames at
 * their due time on the direct framebuffer, and sends browse controls back.
 * Protocol: README.md. Phone side: PhoneSDK/examples/shorts-player/protocol.js */
#include "../common/call_ui.h"

#include "gm_plugin.h"
#include "gm_plugin_input.h"
#include "gm_plugin_libc.h"
#include "gm_plugin_lvgl_api.h"
#include "gsv_decode.h"
#include "icons.h"

#define CHANNEL_DOWN 0x5356U
#define CHANNEL_UP 0x5357U
#define PROTOCOL 1U
#define HEADER 8U
#define FRAME_HEADER 20U
#define MAX_PIXELS 88064U
#define BANDS_PER_BLOCK 4U /* the picture is allocated in pieces, for a fragmented heap */
#define BLOCKS ((GSV_MAX_BANDS + GSV_SPARE + BANDS_PER_BLOCK - 1U) / BANDS_PER_BLOCK)
#define SMOOTH_LIMIT_MS 14U /* slower drawing than this turns smooth enlarging off */
#define QUEUE 32U
#define DUE_TOLERANCE_MS 4
#define LATE_MS 24U
/* Estimated RV32 instructions for one on_loop, so that no call holds the display task
 * for long. Plugin Studio stops a call at about 5 million. */
#define WORK_LIMIT 3000000U
#define SCROLL_DEBOUNCE_MS 350U
/* Layout, physical pixels. A portrait video is 192 wide and leaves 204 on
 * each side; all text lives there and never covers the picture. */
#define MARGIN 20
#define SIDE_WIDTH 164
#define CARD_WIDTH 184
#define LIST_GAP 20
#define CARD_PAD_X 20
#define CARD_PAD_Y 10
#define MESSAGE_WIDTH 440
#define INFO_MS 3000U
#define NOTICE_MS 1500U
#define SLOW_MS 600U
#define UNCONFIRMED_MS 1200U
#define GIVE_UP_MS 6000U
#define PHONE_SILENT_MS 6000U
#define MENU_STEP_MS 160U
#define CAPTION_BYTES 201U
#define CAPTIONS 4U
/* Interface intensities out of 15; the video uses the full range. */
enum { LEVEL_BLACK = 0, LEVEL_FILL = 1, LEVEL_LINE = 4, LEVEL_SECONDARY = 10, LEVEL_PRIMARY = 15 };

enum { DOWN_HELLO = 1, DOWN_OPEN, DOWN_FRAME, DOWN_STATE, DOWN_PING, DOWN_SINK, DOWN_BENCH, DOWN_CAPTION, DOWN_MARKS };
enum { UP_INFO = 1, UP_REPORT, UP_CONTROL, UP_PONG, UP_SINK, UP_BENCH, UP_INPUT };
enum { CONTROL_NEXT = 1, CONTROL_PREVIOUS, CONTROL_TOGGLE, CONTROL_EXIT, CONTROL_VOLUME_UP,
       CONTROL_VOLUME_DOWN, CONTROL_SUSPEND, CONTROL_RESUME,
       CONTROL_LIKE, CONTROL_SAVE, CONTROL_HIDE, CONTROL_DISLIKE };
/* Playback state set by the phone and echoed in every report. */
enum { STATE_IDLE, STATE_LOADING, STATE_PLAYING, STATE_PAUSED, STATE_BUFFERING, STATE_EMPTY, STATE_FAILED, STATE_END, STATE_BLOCKED, STATE_COUNT };
enum { OPTION_GESTURES = 1, OPTION_RAW_INPUT = 2, OPTION_CONTROLS = 4, OPTION_TITLE = 8, OPTION_MENU = 16 };
enum { MARK_LIKED = 1, MARK_SAVED = 2 };
/* The menu beside a paused video, in this order. */
enum { MENU_PLAY, MENU_NEXT, MENU_LIKE, MENU_SAVE, MENU_DISLIKE, MENU_HIDE, MENU_EXIT, MENU_COUNT };
static const uint8_t MENU_ACTIONS[MENU_COUNT] = {CONTROL_TOGGLE, CONTROL_NEXT, CONTROL_LIKE, CONTROL_SAVE, CONTROL_DISLIKE, CONTROL_HIDE, CONTROL_EXIT};
enum { BENCH_NONE, BENCH_FULL, BENCH_VIDEO, BENCH_HEAP };

typedef struct {
    uint32_t offset, seq, due;
    uint16_t length, width, height;
    uint8_t scale;
    bool key;
} frame_t;

typedef struct {
    uint32_t due;
    bool large;
    char text[CAPTION_BYTES];
} caption_t;

typedef struct {
    const gm_plugin_host_api_t *host;
    const gm_plugin_lvgl_api_t *ui;
    const gm_plugin_libc_extension_api_t *libc;
    const gm_plugin_input_extension_api_t *input;
    gm_plugin_display_info_t display;
    /* video */
    uint8_t *arena, *block[BLOCKS];
    gsv_t video;
    uint32_t arena_size, block_size, blocks, write;
    frame_t queue[QUEUE];
    uint8_t head, count;
    bool smooth;
    uint32_t draw_average; /* 1/8 ms */
    uint16_t width, height, x, y;
    uint8_t scale;
    bool have_picture, need_key, force_full;
    uint32_t force_until;
    /* One frame is decoded ahead, in the picture itself: started, then ready until due.
     * A torn picture lost its frame halfway and waits for a key frame. */
    bool started, ready, torn;
    uint8_t behind; /* frames skipped in a row */
    uint32_t ready_due, ready_seq, spent;
    uint16_t epoch;
    uint32_t next_seq, done_seq;
    /* counters reported to the phone */
    uint32_t rx_frames, rx_bytes, presented, skipped, dropped, decode_ms, blit_ms, loops;
    uint32_t report_at, sink_bytes, sink_messages, sink_start;
    int32_t min_slack;
    uint16_t max_decode;
    /* interface */
    gm_plugin_lvgl_obj_t *screen, *side, *title, *credit, *status, *status_icon, *controls, *press_action;
    gm_plugin_lvgl_obj_t *message, *message_icon, *headline, *body, *chip, *chip_icon, *chip_text, *chip_hint;
    gm_plugin_lvgl_obj_t *menu, *menu_focus, *menu_rows[MENU_COUNT], *caption, *caption_text[2];
    caption_t captions[CAPTIONS]; /* [0] is shown once due, the rest wait */
    uint8_t caption_count, focus, marks;
    bool caption_on;
    uint16_t clip; /* the picture is not drawn below this line */
    uint32_t view, open_at, state_at, first_frame_at, control_at, notice_at, heard_at, painted_at;
    char detail[84];
    uint8_t state;
    bool heard, waiting, notice, epoch_frame, covered, blanked;
    uint32_t last_scroll;
    uint8_t options;
    bool running, connected, raw_active, exiting;
    /* device benchmark */
    uint8_t bench;
    uint16_t bench_count, bench_done;
    uint32_t bench_start, bench_busy;
} player_t;

static player_t player;
static example_call_ui_t s_call_ui;

static uint16_t get16(const uint8_t *p) { return (uint16_t)(p[0] | (uint16_t)p[1] << 8); }
static uint32_t get32(const uint8_t *p) { return (uint32_t)get16(p) | (uint32_t)get16(p + 2) << 16; }
static void put16(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void put32(uint8_t *p, uint32_t v) { put16(p, v); put16(p + 2, v >> 16); }

static void copy_bytes(player_t *s, void *to, const void *from, uint32_t n)
{
    if (s->libc != NULL) { (void)s->libc->memcpy(to, from, n); return; }
    for (uint32_t i = 0; i < n; ++i) ((uint8_t *)to)[i] = ((const uint8_t *)from)[i];
}

static bool send_up(player_t *s, uint8_t *m, uint8_t op, uint32_t seq, uint32_t length)
{
    m[0] = PROTOCOL; m[1] = op; put16(m + 2, s->epoch); put32(m + 4, seq);
    return s->host->bt_send(CHANNEL_UP, m, length) == GM_PLUGIN_OK;
}

static void send_control(player_t *s, uint8_t action)
{
    uint8_t m[12] = {0};
    m[8] = action;
    if (!send_up(s, m, UP_CONTROL, 0, sizeof(m))) s->host->log("shorts: control %u not sent", (unsigned)action);
}

/* ---- interface ------------------------------------------------------------ */
typedef gm_plugin_lvgl_obj_t obj_t;

static void style(player_t *s, obj_t *o, gm_plugin_lvgl_style_prop_t key, int32_t value)
{
    s->ui->style_set(o, key, gm_plugin_lvgl_style_number(value), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}

static void shade(player_t *s, obj_t *o, gm_plugin_lvgl_style_prop_t key, uint8_t level)
{
    s->ui->style_set(o, key, gm_plugin_lvgl_style_color((uint8_t)(level * 17U)), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}

static void show(player_t *s, obj_t *o, bool visible)
{
    if (o == NULL) return;
    if (visible) s->ui->obj_clear_flag(o, GM_PLUGIN_LVGL_FLAG_HIDDEN);
    else s->ui->obj_add_flag(o, GM_PLUGIN_LVGL_FLAG_HIDDEN);
}

static void place(player_t *s, obj_t *o, int32_t x, int32_t y, int32_t w, int32_t h)
{
    s->ui->obj_set_pos(o, (int16_t)x, (int16_t)y);
    s->ui->obj_set_size(o, (int16_t)w, (int16_t)h);
}

static obj_t *make_box(player_t *s, obj_t *parent, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t fill, uint8_t border)
{
    static const uint8_t padding[] = {GM_PLUGIN_LVGL_STYLE_PAD_TOP, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM,
        GM_PLUGIN_LVGL_STYLE_PAD_LEFT, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT};
    obj_t *o = parent != NULL ? s->ui->obj_create(parent) : NULL;
    if (o == NULL) return NULL;
    place(s, o, x, y, w, h);
    for (uint32_t i = 0; i < sizeof(padding); ++i) style(s, o, padding[i], 0);
    shade(s, o, GM_PLUGIN_LVGL_STYLE_BG_COLOR, fill);
    style(s, o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_COVER);
    shade(s, o, GM_PLUGIN_LVGL_STYLE_BORDER_COLOR, border);
    style(s, o, GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH, border != 0U ? 2 : 0);
    style(s, o, GM_PLUGIN_LVGL_STYLE_RADIUS, border != 0U ? 12 : 0);
    s->ui->obj_clear_flag(o, GM_PLUGIN_LVGL_FLAG_SCROLLABLE);
    return o;
}

static const gm_plugin_lvgl_font_t *font_of(player_t *s, bool large) { return large ? s->ui->font_large : s->ui->font_default; }

/* 150% of the nominal 23 and 29 pixel sizes, or the font's own line if taller. */
static int32_t line_height(player_t *s, bool large)
{
    const int32_t wanted = large ? 44 : 35, natural = s->ui->font_get_line_height(font_of(s, large));
    return natural > wanted ? natural : wanted;
}

static obj_t *make_label(player_t *s, obj_t *parent, bool large, uint8_t level, uint8_t align)
{
    obj_t *o = parent != NULL ? s->ui->label_create(parent) : NULL;
    gm_plugin_lvgl_style_value_t font = {0};
    if (o == NULL) return NULL;
    font.ptr = font_of(s, large);
    s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_TEXT_FONT, font, GM_PLUGIN_LVGL_SELECTOR_MAIN);
    style(s, o, GM_PLUGIN_LVGL_STYLE_TEXT_LINE_SPACE, line_height(s, large) - s->ui->font_get_line_height(font.ptr));
    shade(s, o, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, level);
    style(s, o, GM_PLUGIN_LVGL_STYLE_TEXT_ALIGN, align);
    s->ui->label_set_long_mode(o, GM_PLUGIN_LVGL_LABEL_DOT);
    s->ui->label_set_text(o, "");
    return o;
}

/* Measures with the Host font, limits the lines and returns the height used. */
static int32_t put_text(player_t *s, obj_t *o, const char *text, bool large, int32_t x, int32_t y, int32_t w, int32_t max_lines)
{
    const int32_t natural = s->ui->font_get_line_height(font_of(s, large)), line = line_height(s, large);
    gm_plugin_lvgl_point_t size = {0, 0};
    int32_t lines;
    if (o == NULL) return 0;
    show(s, o, text[0] != 0);
    if (text[0] == 0) return 0;
    s->ui->text_get_size(&size, text, font_of(s, large), 0, (int16_t)(line - natural), (int16_t)w, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    lines = (size.y + line - natural + line - 1) / line;
    if (lines < 1) lines = 1;
    if (lines > max_lines) lines = max_lines;
    place(s, o, x, y, w, lines * line - (line - natural));
    s->ui->label_set_text(o, text);
    return lines * line;
}

static obj_t *make_icon(player_t *s, obj_t *parent, uint8_t icon)
{
    const gm_plugin_lvgl_image_dsc_t source = {.struct_size = sizeof(gm_plugin_lvgl_image_dsc_t), .data = ICONS[icon], .data_size = ICON_BYTES, .width = ICON_SIZE, .height = ICON_SIZE,
        .format = GM_PLUGIN_LVGL_IMAGE_INDEXED_4BIT};
    /* Indexed images arrived in LVGL table 1.1; text alone still says it all. */
    if (parent == NULL || !GM_PLUGIN_VERSION_COMPATIBLE(s->ui->api_version, GM_PLUGIN_VERSION(1U, 1U)) || s->ui->struct_size < GM_PLUGIN_LVGL_API_1_1_SIZE) return NULL;
    return s->ui->image_create(parent, &source);
}

static void set_icon(player_t *s, obj_t *o, uint8_t icon, int32_t x, int32_t y)
{
    if (o == NULL) return;
    show(s, o, icon != ICON_NONE);
    if (icon == ICON_NONE) return;
    const gm_plugin_lvgl_image_dsc_t source = {.struct_size = sizeof(gm_plugin_lvgl_image_dsc_t), .data = ICONS[icon], .data_size = ICON_BYTES, .width = ICON_SIZE, .height = ICON_SIZE,
        .format = GM_PLUGIN_LVGL_IMAGE_INDEXED_4BIT};
    (void)s->ui->image_set_source(o, &source);
    s->ui->obj_set_pos(o, (int16_t)x, (int16_t)y);
}

static bool build_ui(player_t *s)
{
    static const char *const hints[3][2] = {{"Press", "Play"}, {"Press twice", "Next"}, {"Hold", "Exit"}};
    const int32_t w = s->display.width, h = s->display.height, line = line_height(s, false);
    const int32_t card = 2 * line + 2 * CARD_PAD_Y;
    obj_t *root = s->ui->root_get();
    if (root == NULL) return false;
    s->ui->obj_clean(root);
    s->screen = make_box(s, root, 0, 0, w, h, LEVEL_BLACK, 0);
    s->side = make_box(s, s->screen, 0, 0, MARGIN + SIDE_WIDTH + 4, h, LEVEL_BLACK, 0);
    s->title = make_label(s, s->side, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    s->credit = make_label(s, s->side, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    s->status = make_label(s, s->side, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    s->status_icon = make_icon(s, s->side, ICON_LOADING);
    /* What the button does, while paused or always if chosen. The outline marks the action
     * that a single press or a ring's select triggers. */
    s->controls = make_box(s, s->screen, w - CARD_WIDTH - 10, 0, CARD_WIDTH, h, LEVEL_BLACK, 0);
    if (s->controls == NULL) return false;
    for (int32_t i = 0, y = (h - card - 2 * (2 * line + LIST_GAP)) / 2; i < 3; ++i) {
        const int32_t inner = i == 0 ? CARD_PAD_Y : 0, frame = i == 0 ? 2 : 0;
        obj_t *item = make_box(s, s->controls, 0, y, CARD_WIDTH, 2 * line + 2 * inner, i == 0 ? LEVEL_FILL : LEVEL_BLACK, i == 0 ? LEVEL_PRIMARY : 0);
        obj_t *action = make_label(s, item, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
        obj_t *gesture = make_label(s, item, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
        if (action == NULL || gesture == NULL) return false;
        if (i == 0) s->press_action = action;
        (void)put_text(s, action, hints[i][1], false, CARD_PAD_X - frame, inner - frame, CARD_WIDTH - 2 * CARD_PAD_X, 1);
        (void)put_text(s, gesture, hints[i][0], false, CARD_PAD_X - frame, inner - frame + line, CARD_WIDTH - 2 * CARD_PAD_X, 1);
        y += 2 * line + 2 * inner + LIST_GAP;
    }
    s->caption = make_box(s, s->screen, 0, 0, w, h, LEVEL_BLACK, 0);
    for (uint32_t i = 0; i < 2U; ++i) s->caption_text[i] = make_label(s, s->caption, i != 0U, LEVEL_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    s->menu = make_box(s, s->screen, w - CARD_WIDTH - 10, 0, CARD_WIDTH + 10, h, LEVEL_BLACK, 0);
    s->menu_focus = make_box(s, s->menu, 0, 0, CARD_WIDTH, line + 10, LEVEL_FILL, LEVEL_PRIMARY);
    for (uint32_t i = 0; i < MENU_COUNT; ++i)
        if ((s->menu_rows[i] = make_label(s, s->menu, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT)) == NULL) return false;
    if (s->caption_text[0] == NULL || s->caption_text[1] == NULL || s->menu_focus == NULL) return false;
    show(s, s->caption, false); show(s, s->menu, false);
    s->message = make_box(s, s->screen, 0, 0, w, h, LEVEL_BLACK, 0);
    s->message_icon = make_icon(s, s->message, ICON_PLAY);
    s->headline = make_label(s, s->message, true, LEVEL_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    s->body = make_label(s, s->message, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    obj_t *exit = make_label(s, s->message, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    (void)put_text(s, exit, "Hold to exit", false, (w - MESSAGE_WIDTH) / 2, h - MARGIN - line, MESSAGE_WIDTH, 1);
    /* For wide videos, which leave no room beside the picture. */
    s->chip = make_box(s, s->screen, 0, 0, 10, 10, LEVEL_FILL, LEVEL_LINE);
    s->chip_icon = make_icon(s, s->chip, ICON_PAUSE);
    s->chip_text = make_label(s, s->chip, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    s->chip_hint = make_label(s, s->chip, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    if (s->side == NULL || s->title == NULL || s->credit == NULL || s->status == NULL || s->headline == NULL ||
        s->body == NULL || exit == NULL || s->chip_text == NULL || s->chip_hint == NULL) return false;
    show(s, s->side, false); show(s, s->controls, false); show(s, s->chip, false);
    s->view = UINT32_MAX;
    return true;
}

/* LVGL may repaint over the video after a visibility change, so repaint whole
 * pictures for a short time instead of only the changed area. */
static void repaint_soon(player_t *s) { s->force_full = true; s->force_until = s->host->monotonic_ms() + 300U; }

static bool paint(player_t *s, uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, uint8_t what);
enum { PAINT_VIDEO, PAINT_BLACK, PAINT_TEST };

static void show_message(player_t *s, uint8_t icon, const char *headline, const char *body)
{
    const int32_t w = s->display.width, h = s->display.height, x = (w - MESSAGE_WIDTH) / 2, line = line_height(s, false);
    /* Measure first, then centre the group above the exit hint. */
    const int32_t top = put_text(s, s->headline, headline, true, x, 0, MESSAGE_WIDTH, 2);
    const int32_t bottom = put_text(s, s->body, body, false, x, 0, MESSAGE_WIDTH, 2);
    const int32_t art = s->message_icon != NULL ? (int32_t)ICON_SIZE + LIST_GAP : 0;
    int32_t y = (h - MARGIN - line - art - top - bottom) / 2;
    set_icon(s, s->message_icon, icon, (w - (int32_t)ICON_SIZE) / 2, y);
    (void)put_text(s, s->headline, headline, true, x, y + art, MESSAGE_WIDTH, 2);
    (void)put_text(s, s->body, body, false, x, y + art + top, MESSAGE_WIDTH, 2);
}

static void show_status(player_t *s, uint8_t icon, const char *text, bool wide, const char *hint)
{
    const int32_t w = s->display.width, h = s->display.height, line = line_height(s, false);
    if (!wide) {
        const int32_t used = put_text(s, s->status, text, false, MARGIN, 0, SIDE_WIDTH, 2);
        (void)put_text(s, s->status, text, false, MARGIN, h - MARGIN - used, SIDE_WIDTH, 2);
        set_icon(s, s->status_icon, icon, MARGIN, h - MARGIN - used - CARD_PAD_Y - (int32_t)ICON_SIZE);
        return;
    }
    const int32_t frame = 2, text_x = CARD_PAD_X + (s->chip_icon != NULL ? (int32_t)ICON_SIZE + 10 : 0), room = MESSAGE_WIDTH;
    gm_plugin_lvgl_point_t a = {0, 0}, b = {0, 0};
    s->ui->text_get_size(&a, text, s->ui->font_default, 0, 0, (int16_t)room, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    s->ui->text_get_size(&b, hint, s->ui->font_default, 0, 0, (int16_t)room, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    const int32_t inner = (a.x > b.x ? a.x : b.x) + 2, lines = hint[0] != 0 ? 2 : 1;
    const int32_t cw = (text_x + inner + CARD_PAD_X + 1) & ~1, ch = lines * line + 2 * CARD_PAD_Y;
    place(s, s->chip, ((w - cw) / 2) & ~1, (h - ch) / 2, cw, ch);
    set_icon(s, s->chip_icon, icon, CARD_PAD_X - frame, CARD_PAD_Y + (line - (int32_t)ICON_SIZE) / 2 - frame);
    (void)put_text(s, s->chip_text, text, false, text_x - frame, CARD_PAD_Y - frame, inner, 1);
    (void)put_text(s, s->chip_hint, hint, false, text_x - frame, CARD_PAD_Y - frame + line, inner, 1);
}

static bool menu_open(const player_t *s) { return s->state == STATE_PAUSED && (s->options & OPTION_MENU) != 0U && s->blanked == false && s->have_picture && s->connected; }

static void show_menu(player_t *s)
{
    static const char *const names[MENU_COUNT] = {"Play", "Next video", "Like", "Save", "Dislike", "Not for me", "Exit"};
    const int32_t h = s->display.height, line = line_height(s, false), step = (h - 2 * 8) / (int32_t)MENU_COUNT;
    for (int32_t i = 0; i < (int32_t)MENU_COUNT; ++i) {
        const char *name = i == MENU_LIKE && (s->marks & MARK_LIKED) ? "Liked" : i == MENU_SAVE && (s->marks & MARK_SAVED) ? "Saved" : names[i];
        const int32_t y = 8 + i * step;
        if (i == s->focus) place(s, s->menu_focus, 0, y, CARD_WIDTH, step - 2);
        (void)put_text(s, s->menu_rows[i], name, false, CARD_PAD_X, y + (step - 2 - line) / 2 + (line - s->ui->font_get_line_height(s->ui->font_default)) / 2, CARD_WIDTH - 2 * CARD_PAD_X, 1);
        shade(s, s->menu_rows[i], GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, i == s->focus ? LEVEL_PRIMARY : LEVEL_SECONDARY);
    }
}

/* Beside a tall video, or on its own strip below a wide one. */
static void show_caption(player_t *s, bool wide)
{
    const caption_t *c = &s->captions[0];
    const int32_t w = s->display.width, h = s->display.height, line = line_height(s, c->large), strip = 2 * line + 8;
    obj_t *label = s->caption_text[c->large ? 1 : 0];
    show(s, s->caption_text[c->large ? 0 : 1], false);
    if (wide) {
        place(s, s->caption, 0, h - strip, w, strip);
        (void)put_text(s, label, c->text, c->large, MARGIN, 4, w - 2 * MARGIN, 2);
        style(s, label, GM_PLUGIN_LVGL_STYLE_TEXT_ALIGN, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    } else {
        const int32_t most = (h - 2 * MARGIN) / line;
        place(s, s->caption, w - CARD_WIDTH - 10, 0, CARD_WIDTH + 10, h);
        const int32_t used = put_text(s, label, c->text, c->large, 0, 0, CARD_WIDTH, most);
        (void)put_text(s, label, c->text, c->large, 0, (h - used) / 2, CARD_WIDTH, most);
        style(s, label, GM_PLUGIN_LVGL_STYLE_TEXT_ALIGN, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    }
    s->clip = wide ? (uint16_t)(h - strip) : s->display.height;
}

/* Moves waiting captions to the front when their time has come. */
static void advance_captions(player_t *s, uint32_t now)
{
    while (s->caption_count > (s->caption_on ? 1U : 0U)) {
        const caption_t *next = &s->captions[s->caption_on ? 1 : 0];
        if ((int32_t)(next->due - now) > DUE_TOLERANCE_MS) return;
        if (s->caption_on) {
            for (uint32_t i = 1; i < s->caption_count; ++i) copy_bytes(s, &s->captions[i - 1U], &s->captions[i], sizeof(caption_t));
            s->caption_count--;
        }
        s->caption_on = s->captions[0].text[0] != 0;
        if (!s->caption_on) {
            for (uint32_t i = 1; i < s->caption_count; ++i) copy_bytes(s, &s->captions[i - 1U], &s->captions[i], sizeof(caption_t));
            s->caption_count--;
        }
        s->view = UINT32_MAX;
    }
}

/* Chooses what to show from the state alone. Cheap when nothing changed, so
 * it runs in every loop; labels are touched only when the view changes. */
enum { VIEW_WELCOME = 1, VIEW_OPEN_PHONE, VIEW_FINDING, VIEW_EMPTY, VIEW_FAILED, VIEW_END, VIEW_DISCONNECTED, VIEW_SILENT, VIEW_BLOCKED, VIEW_READY };
enum { STATUS_NONE, STATUS_LOADING, STATUS_BUFFERING, STATUS_PAUSED, STATUS_WAITING, STATUS_NOTICE };

static void render(player_t *s)
{
    const uint32_t now = s->host->monotonic_ms();
    const bool wide = s->have_picture && s->x < MARGIN + SIDE_WIDTH + 16;
    uint32_t message = 0, status = STATUS_NONE, view;
    bool info = false, controls = false, menu = false, caption;
    if (s->screen == NULL) return;
    advance_captions(s, now);
    if (s->notice && now - s->notice_at > NOTICE_MS) s->notice = false;
    if (s->waiting && now - s->control_at > GIVE_UP_MS) s->waiting = false;
    if (!s->connected) message = VIEW_DISCONNECTED;
    else if (!s->heard) message = VIEW_OPEN_PHONE;
    else if (now - s->heard_at > PHONE_SILENT_MS) message = VIEW_SILENT;
    else if (s->state == STATE_EMPTY) message = VIEW_EMPTY;
    else if (s->state == STATE_FAILED) message = VIEW_FAILED;
    else if (s->state == STATE_END) message = VIEW_END;
    else if (s->state == STATE_BLOCKED) message = VIEW_BLOCKED;
    else if (s->state == STATE_IDLE) message = VIEW_WELCOME; /* also when a reopened phone app replaces a video */
    else if (!s->have_picture) message = s->state == STATE_PAUSED ? VIEW_READY : VIEW_FINDING;
    if (message == 0U) {
        if (s->state == STATE_PAUSED) { status = s->notice && !wide ? STATUS_NOTICE : STATUS_PAUSED; controls = !wide; info = true; menu = (s->options & OPTION_MENU) != 0U; }
        else if (s->notice) status = STATUS_NOTICE;
        else if (!s->epoch_frame) { if (now - s->open_at > SLOW_MS) status = STATUS_LOADING; }
        else if (s->state == STATE_BUFFERING && now - s->state_at > SLOW_MS) status = STATUS_BUFFERING;
        info = info || !s->epoch_frame || now - s->first_frame_at < INFO_MS;
        /* The user may want these beside the video all the time. */
        info = info || (s->options & OPTION_TITLE) != 0U;
        controls = controls || ((s->options & OPTION_CONTROLS) != 0U && !wide);
        /* A card on a wide video would stop it, so a moving one keeps going. */
        if (s->waiting && now - s->control_at > UNCONFIRMED_MS && (!wide || s->state != STATE_PLAYING)) { status = STATUS_WAITING; info = false; }
        if (wide) { info = false; if (status == STATUS_NOTICE) status = STATUS_NONE; }
        if (menu) { controls = false; if (wide && status == STATUS_PAUSED) status = STATUS_NONE; }
    }
    caption = message == 0U && !menu && s->state != STATE_PAUSED && s->caption_on && !(wide && status != STATUS_NONE);
    if (caption && !wide) controls = false;
    view = message | status << 4 | (uint32_t)info << 8 | (uint32_t)controls << 9 | (uint32_t)wide << 10 | (uint32_t)(s->state == STATE_PAUSED) << 11 |
        (uint32_t)menu << 12 | (uint32_t)caption << 13 | (uint32_t)(menu ? s->focus : 0U) << 14 | (uint32_t)(menu ? s->marks : 0U) << 18;
    if (view == s->view) return;
    s->view = view;
    /* Leave the last picture in place between videos: no black flash. */
    if (message != 0U && !s->blanked && s->have_picture)
        (void)paint(s, s->x, s->y, (uint16_t)(s->x + s->width * s->scale), (uint16_t)(s->y + s->height * s->scale), PAINT_BLACK);
    s->blanked = message != 0U;
    switch (message) {
    case VIEW_WELCOME: show_message(s, ICON_PLAY, "Source Shorts Player", "Start a feed on your phone"); break;
    case VIEW_OPEN_PHONE: show_message(s, ICON_PHONE, "Source Shorts Player", "Start Source Shorts Player on your phone"); break;
    case VIEW_FINDING: show_message(s, ICON_LOADING, "Loading videos", ""); break;
    case VIEW_EMPTY: show_message(s, ICON_SEARCH, "No videos found", "Choose another feed on your phone"); break;
    case VIEW_FAILED: show_message(s, ICON_ALERT, "Can't play videos", s->detail[0] != 0 ? s->detail : "Check your phone's connection"); break;
    case VIEW_END: show_message(s, ICON_DONE, "You're all caught up", "Press to watch again"); break;
    case VIEW_DISCONNECTED: show_message(s, ICON_PHONE, "Phone disconnected", "Reconnect in the MemoMind app"); break;
    case VIEW_SILENT: show_message(s, ICON_PHONE, "Phone not responding", "Unlock it and start Source Shorts Player"); break;
    case VIEW_BLOCKED: show_message(s, ICON_PHONE, "Tap Play on your phone", "It allows the sound to start"); break;
    case VIEW_READY: show_message(s, ICON_PLAY, "Ready to watch", "Press to play"); break;
    default: break;
    }
    if (message == 0U) {
        switch (status) {
        case STATUS_LOADING: show_status(s, ICON_LOADING, "Loading", wide, ""); break;
        case STATUS_BUFFERING: show_status(s, ICON_LOADING, "Buffering", wide, ""); break;
        case STATUS_PAUSED: show_status(s, ICON_PAUSE, "Paused", wide, "Press to play, hold to exit"); break;
        case STATUS_WAITING: show_status(s, ICON_PHONE, "Waiting for phone", wide, ""); break;
        case STATUS_NOTICE: show_status(s, ICON_NONE, s->detail, false, ""); break;
        default: break;
        }
    }
    show(s, s->message, message != 0U);
    show(s, s->title, info); show(s, s->credit, info);
    show(s, s->status, status != STATUS_NONE && !wide); if (status == STATUS_NONE || wide || status == STATUS_NOTICE) show(s, s->status_icon, false);
    show(s, s->side, message == 0U && !wide && (info || status != STATUS_NONE));
    if (controls) (void)put_text(s, s->press_action, s->state == STATE_PAUSED ? "Play" : "Pause", false, CARD_PAD_X - 2, CARD_PAD_Y - 2, CARD_WIDTH - 2 * CARD_PAD_X, 1);
    show(s, s->controls, controls);
    if (menu) show_menu(s);
    s->clip = s->display.height;
    if (caption) show_caption(s, wide);
    show(s, s->menu, menu); show(s, s->caption, caption);
    show(s, s->chip, message == 0U && wide && status != STATUS_NONE);
    /* The video must not be painted over a message or a card on top of it. */
    s->covered = message != 0U || (wide && (status != STATUS_NONE || menu));
    repaint_soon(s);
}

static void copy_text(player_t *s, char *to, uint32_t room, const uint8_t *data, uint32_t length)
{
    if (length > room - 1U) length = room - 1U;
    copy_bytes(s, to, data, length);
    to[length] = 0;
}

static void set_info(player_t *s, const uint8_t *title, uint32_t title_length, const uint8_t *credit, uint32_t credit_length)
{
    char text[128];
    copy_text(s, text, sizeof(text), title, title_length);
    const int32_t used = put_text(s, s->title, text, false, MARGIN, MARGIN, SIDE_WIDTH, 3);
    copy_text(s, text, sizeof(text), credit, credit_length);
    (void)put_text(s, s->credit, text, false, MARGIN, MARGIN + used + CARD_PAD_Y, SIDE_WIDTH, 2);
}

/* ---- framebuffer ---------------------------------------------------------- */
/* The macroblocks to draw in one row of the picture. Deblocking changes up to 2 pixels
 * of the neighbours and enlarging reads 1 more, so 4 pixels around count too. */
static bool changed_span(const player_t *s, uint32_t y, uint32_t *x0, uint32_t *x1)
{
    const uint32_t b = y >> 4, in = y & 15U;
    uint32_t mask, first = 0, last = 31U;
    if (s->force_full) { *x0 = 0; *x1 = s->width; return true; }
    mask = s->video.changed[b];
    if (in < 4U && b != 0U) mask |= s->video.changed[b - 1U];
    if (in >= 12U && b + 1U < s->video.height / 16U) mask |= s->video.changed[b + 1U];
    if (mask == 0U) return false;
    while ((mask >> first & 1U) == 0U) ++first;
    while ((mask >> last & 1U) == 0U) --last;
    *x0 = first != 0U ? first * 16U - 4U : 0U; *x1 = last * 16U + 20U;
    if (*x1 > s->width) *x1 = s->width;
    return true;
}

static void paint_row(player_t *s, uint8_t *row, uint16_t y, uint16_t x0, uint16_t x1, uint8_t what)
{
    uint8_t *d = row + x0 / 2U;
    const uint32_t bytes = (uint32_t)(x1 - x0) / 2U;
    const uint8_t shade = what == PAINT_BLACK ? 0U : (uint8_t)((((y >> 4) + s->bench_done) & 15U) * 17U);
    for (uint32_t i = 0; i < bytes; ++i) d[i] = shade;
}

/* Draws one display row of the video and widens the drawn span x0..x1. */
static void paint_video_row(player_t *s, uint8_t *row, uint32_t line, uint32_t *x0, uint32_t *x1)
{
    uint32_t a, b;
    if (!changed_span(s, s->scale == 1U ? line : line >> 1, &a, &b)) return;
    uint16_t *d = (uint16_t *)(void *)(row + (s->x + a * s->scale) / 2U);
    if (s->scale == 1U) gsv_draw(&s->video, d, line, a, b);
    else if (!s->smooth) gsv_draw_double(&s->video, d, line, a, b);
    else gsv_draw_smooth(&s->video, d, line, a, b, s->width, s->height);
    if (a < *x0) *x0 = a;
    if (b > *x1) *x1 = b;
}

static bool paint(player_t *s, uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, uint8_t what)
{
    uint16_t y = y0;
    if (s_call_ui.active || !s->running || x0 >= x1 || y0 >= y1) return false;
    while (y < y1) {
        gm_plugin_framebuffer_surface_t f;
        gm_plugin_rect_t dirty;
        uint32_t end, a = UINT32_MAX, b = 0;
        if (s->host->graphics.framebuffer.lock(y, &f) != GM_PLUGIN_OK) return false;
        end = (uint32_t)f.y + f.height;
        if (f.pixels == NULL || f.y > y || end <= y || f.width < x1 || f.stride < (f.width + 1U) / 2U ||
            (what == PAINT_VIDEO && (((uintptr_t)f.pixels | f.stride) & 1U) != 0U)) {
            (void)s->host->graphics.framebuffer.unlock(NULL, false);
            return false;
        }
        if (end > y1) end = y1;
        dirty.x = (int16_t)x0; dirty.y = (int16_t)y;
        dirty.width = (uint16_t)(x1 - x0); dirty.height = (uint16_t)(end - y);
        for (; y < end; ++y) {
            uint8_t *row = f.pixels + (uint32_t)(y - f.y) * f.stride;
            if (what == PAINT_VIDEO) paint_video_row(s, row, (uint32_t)(y - s->y), &a, &b);
            else paint_row(s, row, y, x0, x1, what);
        }
        if (what == PAINT_VIDEO && b != 0U) { dirty.x = (int16_t)(s->x + a * s->scale); dirty.width = (uint16_t)((b - a) * s->scale); }
        if (s->host->graphics.framebuffer.unlock(what == PAINT_VIDEO && b == 0U ? NULL : &dirty, end == y1) != GM_PLUGIN_OK) return false;
    }
    return true;
}

static bool picture_whole(const player_t *s) { return s->have_picture && !s->started && !s->torn; }

/* The display rows that need drawing; the last one has something to draw. */
static bool video_rows(const player_t *s, uint32_t *top, uint32_t *end)
{
    uint32_t a, b, first = 0, last = s->height;
    if (s->y >= s->clip) return false;
    if (last * s->scale > (uint32_t)(s->clip - s->y)) last = (uint32_t)(s->clip - s->y) / s->scale;
    while (first < last && !changed_span(s, first, &a, &b)) first += 4U;
    while (last > first && !changed_span(s, last - 1U, &a, &b)) --last;
    *top = s->y + first * s->scale; *end = s->y + last * s->scale;
    return first < last;
}

static uint32_t paint_work(const player_t *s)
{
    uint32_t top, end;
    if (s->covered || !video_rows(s, &top, &end)) return 0;
    return (end - top) * s->width * (s->scale == 1U ? 6U : s->smooth ? 16U : 8U);
}

static bool paint_video(player_t *s)
{
    uint32_t top, end;
    if (!picture_whole(s) || s->covered) { s->force_full = s->force_full || s->covered; return false; }
    if (video_rows(s, &top, &end) &&
        !paint(s, s->x, (uint16_t)top, (uint16_t)(s->x + s->width * s->scale), (uint16_t)end, PAINT_VIDEO)) {
        s->force_full = true; /* keep the damage until a paint succeeds */
        return false;
    }
    for (uint32_t i = 0; i < GSV_MAX_BANDS; ++i) s->video.changed[i] = 0;
    if (s->force_full && (int32_t)(s->host->monotonic_ms() - s->force_until) >= 0) s->force_full = false;
    return true;
}

/* ---- stream --------------------------------------------------------------- */
static void drop_queue(player_t *s)
{
    s->head = s->count = 0; s->write = 0; s->need_key = true;
    if (s->started) s->torn = true;
    s->started = s->ready = false; s->behind = 0;
}

static void free_picture(player_t *s)
{
    for (uint32_t i = 0; i < BLOCKS; ++i) { s->host->free(s->block[i]); s->block[i] = NULL; }
    s->block_size = s->blocks = 0;
}

static bool same_geometry(const player_t *s, const frame_t *f)
{
    return s->blocks != 0U && s->width == f->width && s->height == f->height && s->scale == f->scale;
}

static bool set_geometry(player_t *s, const frame_t *f)
{
    const uint32_t wide = (f->width + 15U) & ~15U, bands = (f->height + 15U) / 16U;
    const uint32_t size = wide * 16U * BANDS_PER_BLOCK, count = (bands + GSV_SPARE + BANDS_PER_BLOCK - 1U) / BANDS_PER_BLOCK;
    const uint32_t w = (uint32_t)f->width * f->scale, h = (uint32_t)f->height * f->scale;
    if (same_geometry(s, f)) return true;
    if (s->covered) s->ui->obj_invalidate(s->screen); /* LVGL clears around the card */
    else if (s->have_picture)
        (void)paint(s, s->x, s->y, (uint16_t)(s->x + s->width * s->scale), (uint16_t)(s->y + s->height * s->scale), PAINT_BLACK);
    s->have_picture = false;
    if (size > s->block_size || count > s->blocks) {
        free_picture(s);
        s->width = 0; /* not the old size any more */
        for (uint32_t i = 0; i < count; ++i) if ((s->block[i] = s->host->alloc(size)) == NULL) {
            free_picture(s);
            s->host->log("shorts: no memory for %ux%u", (unsigned)f->width, (unsigned)f->height);
            return false;
        }
        s->block_size = size; s->blocks = count;
    }
    s->video.width = (uint16_t)wide; s->video.height = (uint16_t)(bands * 16U);
    for (uint32_t i = 0; i < bands + GSV_SPARE; ++i) {
        uint8_t *band = s->block[i / BANDS_PER_BLOCK] + (i % BANDS_PER_BLOCK) * wide * 16U;
        if (i < bands) s->video.band[i] = band; else s->video.spare[i - bands] = band;
    }
    s->width = f->width; s->height = f->height; s->scale = f->scale;
    s->x = (uint16_t)(((s->display.width - w) / 2U) & ~3U); s->y = (uint16_t)((s->display.height - h) / 2U);
    repaint_soon(s);
    return true;
}

/* Decodes the first queued frame until it is ready or the work of this call is used up. */
static bool decode(player_t *s, const frame_t *f, uint32_t *work)
{
    const uint32_t bands = (f->height + 15U) / 16U;
    if (!s->started) {
        gsv_start_t start;
        if (f->key ? !set_geometry(s, f) : (!s->have_picture || s->torn || !same_geometry(s, f))) return false;
        start = gsv_begin(&s->video, s->arena + f->offset, f->length, f->key);
        if (start == GSV_REFUSED) return false;
        s->started = start == GSV_STARTED; s->spent = 0;
        if (!s->started) s->ready = true;
    }
    while (s->started && *work < WORK_LIMIT) {
        const uint32_t done = gsv_row(&s->video);
        if (done == 0U) return false;
        *work += done;
        if (s->video.row == bands) { s->started = s->torn = false; s->ready = true; s->have_picture = true; }
    }
    return true;
}

static void receive_frame(player_t *s, const uint8_t *m, uint32_t length)
{
    frame_t f;
    const uint32_t now = s->host->monotonic_ms();
    uint32_t read, place;
    int32_t slack;
    if (length <= FRAME_HEADER || get16(m + 2) != s->epoch) return;
    f.seq = get32(m + 4); f.due = get32(m + 8);
    f.width = get16(m + 12); f.height = get16(m + 14);
    f.scale = m[18]; f.key = (m[19] & 1U) != 0U;
    length -= FRAME_HEADER;
    s->rx_frames++; s->rx_bytes += length;
    if (f.width == 0U || f.height == 0U || (f.width | f.height) & 7U || f.scale < 1U || f.scale > 2U ||
        (uint32_t)f.width * f.scale > s->display.width || (uint32_t)f.height * f.scale > s->display.height ||
        f.width > GSV_MAX_WIDTH || f.height > GSV_MAX_BANDS * 16U || (uint32_t)f.width * f.height > MAX_PIXELS || length > UINT16_MAX) goto drop;
    if (!f.key && (s->need_key || f.seq != s->next_seq)) goto drop;
    slack = (int32_t)(f.due - now);
    if (slack < s->min_slack) s->min_slack = slack;
    /* Contiguous ring allocation; frames are consumed strictly in order. */
    if (s->count == 0U) s->write = 0;
    if (s->count == QUEUE) goto drop;
    read = s->count != 0U ? s->queue[s->head].offset : 0U;
    if (s->count == 0U || s->write > read) {
        if (s->arena_size - s->write >= length) place = s->write;
        else if (s->count != 0U && read > length) place = 0;
        else goto drop;
    } else if (read - s->write > length) place = s->write;
    else goto drop;
    f.offset = place; f.length = (uint16_t)length;
    copy_bytes(s, s->arena + place, m + FRAME_HEADER, length);
    s->write = place + length;
    s->queue[(s->head + s->count++) % QUEUE] = f;
    s->next_seq = f.seq + 1U; s->need_key = false;
    return;
drop:
    s->dropped++; s->need_key = true;
}

static bool is_due(const player_t *s, uint32_t due) { return (int32_t)(due - s->host->monotonic_ms()) <= DUE_TOLERANCE_MS; }

static void show_frame(player_t *s)
{
    const uint32_t start = s->host->monotonic_ms();
    uint32_t took;
    if (!s->epoch_frame) { s->epoch_frame = true; s->first_frame_at = start; }
    render(s);
    if (paint_video(s)) s->presented++; else s->skipped++;
    took = s->host->monotonic_ms() - start;
    s->blit_ms += took;
    s->draw_average = (s->draw_average * 7U + took * 8U) / 8U;
    if (s->smooth && s->scale == 2U && s->draw_average > SMOOTH_LIMIT_MS * 8U) { s->smooth = false; repaint_soon(s); }
    s->painted_at = start;
}

/* Shows the frame that is due and uses the rest of the call to decode the next one. */
static void play_frames(player_t *s)
{
    uint32_t work = 0;
    bool shown = false;
    for (;;) {
        if (s->ready) {
            if (shown || !is_due(s, s->ready_due)) break;
            /* Late: the next frame should have been on the display for a while. Being a
             * little late looks better than a gap. Skip at most two in a row. */
            if (s->count != 0U && s->behind < 2U && is_due(s, s->queue[s->head].due + LATE_MS)) { s->behind++; s->skipped++; }
            else {
                const uint32_t cost = paint_work(s);
                if (work != 0U && work + cost > WORK_LIMIT) break;
                show_frame(s);
                work += cost; s->behind = 0; shown = true;
            }
            s->ready = false; s->done_seq = s->ready_seq;
        }
        if (s->count == 0U || work >= WORK_LIMIT) break;
        const frame_t *f = &s->queue[s->head];
        const uint32_t start = s->host->monotonic_ms();
        /* A new size clears the screen, so it waits until it is due. */
        if (f->key && !s->started && !same_geometry(s, f) && !is_due(s, f->due)) break;
        const bool ok = decode(s, f, &work);
        const uint32_t elapsed = s->host->monotonic_ms() - start;
        s->decode_ms += elapsed; s->spent += elapsed;
        if (!ok) { s->done_seq = f->seq; s->dropped++; s->have_picture = false; drop_queue(s); s->torn = false; break; }
        if (!s->ready) break; /* continues in the next call */
        if (s->spent > s->max_decode) s->max_decode = s->spent > UINT16_MAX ? UINT16_MAX : (uint16_t)s->spent;
        s->ready_due = f->due; s->ready_seq = f->seq;
        s->head = (uint8_t)((s->head + 1U) % QUEUE); s->count--;
    }
    if (!shown && s->force_full && s->host->monotonic_ms() - s->painted_at >= 100U && (work == 0U || work + paint_work(s) <= WORK_LIMIT)) {
        s->painted_at = s->host->monotonic_ms();
        (void)paint_video(s);
    }
}

static void send_report(player_t *s, uint32_t now)
{
    uint8_t m[61];
    uint32_t bytes = 0;
    for (uint32_t i = 0; i < s->count; ++i) bytes += s->queue[(s->head + i) % QUEUE].length;
    put32(m + 8, now); put32(m + 12, s->next_seq); put32(m + 16, s->done_seq);
    put16(m + 20, bytes); m[22] = s->count;
    m[23] = (uint8_t)((s->need_key ? 1U : 0U) | (s_call_ui.active ? 2U : 0U) | (s->raw_active ? 4U : 0U) | s->state << 3);
    put16(m + 24, (uint16_t)(int16_t)(s->min_slack > 32767 ? 32767 : s->min_slack < -32768 ? -32768 : s->min_slack));
    put16(m + 26, s->max_decode);
    put32(m + 28, s->rx_frames); put32(m + 32, s->presented); put32(m + 36, s->skipped); put32(m + 40, s->dropped);
    put32(m + 44, s->decode_ms); put32(m + 48, s->blit_ms); put32(m + 52, s->loops); put32(m + 56, s->rx_bytes);
    m[60] = s->host->battery_percent != NULL ? s->host->battery_percent() : 0U;
    if (send_up(s, m, UP_REPORT, 0, sizeof(m))) { s->min_slack = INT32_MAX; s->max_decode = 0; }
}

static void send_info(player_t *s)
{
    uint8_t m[24];
    put16(m + 8, s->display.width); put16(m + 10, s->display.height); put16(m + 12, s->display.refresh_hz);
    m[14] = (uint8_t)((s->input != NULL ? 2U : 0U) | (s_call_ui.events != NULL ? 4U : 0U) | (s->libc != NULL ? 8U : 0U));
    m[15] = s->host->battery_percent != NULL ? s->host->battery_percent() : 0U;
    put32(m + 16, s->arena_size); put32(m + 20, s->host->monotonic_ms());
    (void)send_up(s, m, UP_INFO, 0, sizeof(m));
}

/* ---- controls ------------------------------------------------------------- */
static void act(player_t *s, uint8_t action, bool scroll)
{
    const uint32_t now = s->host->monotonic_ms();
    if (s->exiting) return;
    const bool menu = menu_open(s);
    /* Rings report one swipe as several wheel or key steps. */
    if (scroll) { if (now - s->last_scroll < (menu ? MENU_STEP_MS : SCROLL_DEBOUNCE_MS)) return; s->last_scroll = now; }
    if (menu && action <= CONTROL_TOGGLE) {
        if (action != CONTROL_TOGGLE) { s->focus = (uint8_t)((s->focus + (action == CONTROL_NEXT ? 1U : MENU_COUNT - 1U)) % MENU_COUNT); return; }
        action = MENU_ACTIONS[s->focus];
    }
    send_control(s, action);
    if (action == CONTROL_EXIT) { s->exiting = true; s->host->app_exit(); }
    /* Nothing is announced as done until the phone confirms it. */
    else if ((action <= CONTROL_TOGGLE || action >= CONTROL_LIKE) && !s->waiting) { s->waiting = true; s->control_at = now; }
}

static void log_input(player_t *s, uint8_t source, uint8_t key, uint8_t phase, uint8_t device, uint8_t axis, int32_t value)
{
    uint8_t m[20] = {0};
    m[8] = source; m[9] = key; m[10] = phase; m[11] = device; m[12] = axis; put32(m + 16, (uint32_t)value);
    (void)send_up(s, m, UP_INPUT, 0, sizeof(m));
}

static void on_input(void *context, const gm_plugin_input_event_t *e)
{
    player_t *s = context;
    uint8_t action = 0;
    bool scroll = false;
    if (e == NULL || e->struct_size < sizeof(*e) || !s->running) return;
    if (gm_plugin_input_event_class(e) == GM_PLUGIN_INPUT_CLASS_REL) {
        /* A KiWear-style air mouse also moves X/Y; only its wheel browses. */
        if (e->axis != GM_PLUGIN_INPUT_AXIS_WHEEL || e->value == 0) return;
        action = e->value < 0 ? CONTROL_NEXT : CONTROL_PREVIOUS; scroll = true;
    } else {
        if (e->phase != GM_PLUGIN_INPUT_PHASE_DOWN) return;
        switch (e->key) {
        case GM_PLUGIN_INPUT_KEY_DOWN: case GM_PLUGIN_INPUT_KEY_RIGHT: case GM_PLUGIN_INPUT_KEY_PAGE_DOWN:
        case GM_PLUGIN_INPUT_KEY_SCROLL_DOWN: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_UP:
        case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_LEFT: action = CONTROL_NEXT; scroll = true; break;
        case GM_PLUGIN_INPUT_KEY_UP: case GM_PLUGIN_INPUT_KEY_LEFT: case GM_PLUGIN_INPUT_KEY_PAGE_UP:
        case GM_PLUGIN_INPUT_KEY_SCROLL_UP: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_DOWN:
        case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_RIGHT: action = CONTROL_PREVIOUS; scroll = true; break;
        case GM_PLUGIN_INPUT_KEY_NEXT: case GM_PLUGIN_INPUT_KEY_DOUBLE:
        case GM_PLUGIN_INPUT_KEY_TOUCH_DOUBLE_TAP: action = CONTROL_NEXT; break;
        case GM_PLUGIN_INPUT_KEY_PREV: action = CONTROL_PREVIOUS; break;
        case GM_PLUGIN_INPUT_KEY_SELECT: case GM_PLUGIN_INPUT_KEY_PLAY_PAUSE: case GM_PLUGIN_INPUT_KEY_MOUSE_LEFT:
        case GM_PLUGIN_INPUT_KEY_TOUCH_TAP: case GM_PLUGIN_INPUT_KEY_GAMEPAD_A: action = CONTROL_TOGGLE; break;
        case GM_PLUGIN_INPUT_KEY_VOL_UP: action = CONTROL_VOLUME_UP; break;
        case GM_PLUGIN_INPUT_KEY_VOL_DOWN: action = CONTROL_VOLUME_DOWN; break;
        case GM_PLUGIN_INPUT_KEY_BACK: case GM_PLUGIN_INPUT_KEY_HOME:
        case GM_PLUGIN_INPUT_KEY_MOUSE_RIGHT: action = CONTROL_EXIT; break;
        case GM_PLUGIN_INPUT_KEY_TOUCH_DOWN: case GM_PLUGIN_INPUT_KEY_TOUCH_UP:
        case GM_PLUGIN_INPUT_KEY_TOUCH_MOVE: return;
        default: break;
        }
    }
    log_input(s, 1U, e->key, e->phase, e->source, e->axis, e->value);
    if (action != 0U) act(s, action, scroll);
}

static bool on_button(player_t *s, uint16_t button, uint16_t action)
{
    if (button != GM_PLUGIN_BUTTON_PRIMARY || action != GM_PLUGIN_BUTTON_ACTION_RELEASE)
        log_input(s, 0U, (uint8_t)button, (uint8_t)action, 0U, 0U, 0);
    if (button == GM_PLUGIN_BUTTON_PRIMARY) {
        if (action == GM_PLUGIN_BUTTON_ACTION_SINGLE) act(s, CONTROL_TOGGLE, false);
        else if (action == GM_PLUGIN_BUTTON_ACTION_DOUBLE) act(s, CONTROL_NEXT, false);
        else if (action == GM_PLUGIN_BUTTON_ACTION_TRIPLE) act(s, CONTROL_PREVIOUS, false);
        else if (action == GM_PLUGIN_BUTTON_ACTION_LONG || action == GM_PLUGIN_BUTTON_ACTION_VERY_LONG) act(s, CONTROL_EXIT, false);
        else return false;
        return true;
    }
    if (action != GM_PLUGIN_BUTTON_ACTION_TRIGGER) return false;
    switch (button) {
    case GM_PLUGIN_BUTTON_DOWN: case GM_PLUGIN_BUTTON_RIGHT: case GM_PLUGIN_BUTTON_PAGE_DOWN:
    case GM_PLUGIN_BUTTON_SCROLL_DOWN: act(s, CONTROL_NEXT, true); return true;
    case GM_PLUGIN_BUTTON_UP: case GM_PLUGIN_BUTTON_LEFT: case GM_PLUGIN_BUTTON_PAGE_UP:
    case GM_PLUGIN_BUTTON_SCROLL_UP: act(s, CONTROL_PREVIOUS, true); return true;
    case GM_PLUGIN_BUTTON_BACK: case GM_PLUGIN_BUTTON_HOME: act(s, CONTROL_EXIT, false); return true;
    default: return false;
    }
}

static void apply_options(player_t *s, uint8_t options)
{
    if (s->input != NULL) {
        const bool want = (options & OPTION_RAW_INPUT) != 0U;
        if (want && !s->raw_active)
            s->raw_active = s->input->subscribe(GM_PLUGIN_INPUT_CLASS_KEY | GM_PLUGIN_INPUT_CLASS_REL | GM_PLUGIN_INPUT_CLASS_TOUCH,
                                                on_input, s) == GM_PLUGIN_OK;
        else if (!want && s->raw_active) { s->input->unsubscribe(); s->raw_active = false; }
    }
    if ((options ^ s->options) & OPTION_GESTURES && s->host->imu_enable != NULL)
        (void)s->host->imu_enable(options & OPTION_GESTURES ? GM_PLUGIN_IMU_ENABLE_GESTURES : GM_PLUGIN_IMU_ENABLE_NONE);
    s->options = options;
}

/* ---- device benchmark ----------------------------------------------------- */
static void bench_result(player_t *s, uint32_t value)
{
    uint8_t m[24];
    m[8] = s->bench; m[9] = 0; put16(m + 10, s->bench_done); put32(m + 12, s->bench_busy);
    put32(m + 16, s->host->monotonic_ms() - s->bench_start); put32(m + 20, value);
    (void)send_up(s, m, UP_BENCH, 0, sizeof(m));
    s->bench = BENCH_NONE; s->view = UINT32_MAX;
    repaint_soon(s);
}

static void bench_step(player_t *s)
{
    uint32_t start;
    if (s->bench == BENCH_HEAP) {
        uint32_t size = 512U * 1024U;
        void *block = NULL;
        while (size >= 8192U && (block = s->host->alloc(size)) == NULL) size -= 8192U;
        s->host->free(block);
        bench_result(s, block != NULL ? size : 0U);
        return;
    }
    start = s->host->monotonic_ms();
    if (s->bench == BENCH_FULL) (void)paint(s, 0, 0, s->display.width & ~3U, s->display.height, PAINT_TEST);
    else (void)paint(s, 204, 3, 396, 347, PAINT_TEST);
    s->bench_busy += s->host->monotonic_ms() - start;
    if (++s->bench_done >= s->bench_count) {
        const bool full = s->bench == BENCH_FULL;
        (void)paint(s, 0, 0, s->display.width & ~3U, s->display.height, PAINT_BLACK);
        if (full && s->screen != NULL) s->ui->obj_invalidate(s->screen);
        bench_result(s, 0);
    }
}

/* ---- host callbacks ------------------------------------------------------- */
static void on_message(player_t *s, const uint8_t *m, uint32_t length)
{
    uint8_t up[20] = {0};
    if (m == NULL || length < HEADER || m[0] != PROTOCOL) return;
    s->heard = true; s->heard_at = s->host->monotonic_ms();
    switch (m[1]) {
    case DOWN_HELLO:
        s->connected = true;
        send_info(s);
        break;
    case DOWN_OPEN: { /* options, state, index16, total16, title, credit */
        uint32_t title, credit;
        if (length < 16U) return;
        title = m[14];
        if (length < 16U + title) return;
        credit = m[15];
        if (length < 16U + title + credit) return;
        s->epoch = get16(m + 2); s->next_seq = 0; s->done_seq = UINT32_MAX;
        drop_queue(s);
        apply_options(s, m[8]);
        if (m[9] < STATE_COUNT) s->state = m[9];
        s->open_at = s->state_at = s->heard_at; s->epoch_frame = s->waiting = s->notice = false; s->detail[0] = 0;
        s->caption_count = 0; s->caption_on = false; s->marks = 0; s->focus = MENU_PLAY;
        set_info(s, m + 16, title, m + 16 + title, credit);
        s->view = UINT32_MAX; s->report_at = s->heard_at - 1000U; /* confirm at once */
        s->min_slack = INT32_MAX;
        break;
    }
    case DOWN_FRAME: receive_frame(s, m, length); break;
    case DOWN_STATE: /* state code, text length, text */
        if (length < 10U || length < 10U + (uint32_t)m[9] || m[8] >= STATE_COUNT || get16(m + 2) != s->epoch) return;
        if (m[8] != s->state) { s->focus = MENU_PLAY; s->state = m[8]; s->state_at = s->heard_at; s->notice = false; }
        copy_text(s, s->detail, sizeof(s->detail), m + 10, m[9]);
        if (m[9] != 0U && (s->state == STATE_PLAYING || s->state == STATE_LOADING || s->state == STATE_PAUSED)) { s->notice = true; s->notice_at = s->heard_at; }
        s->waiting = false; s->report_at = s->heard_at - 1000U;
        if (s->notice || s->state == STATE_FAILED) s->view = UINT32_MAX;
        break;
    case DOWN_CAPTION: { /* due32, large, text length, text */
        if (length < 14U || length < 14U + (uint32_t)m[13] || get16(m + 2) != s->epoch) return;
        if (s->caption_count == CAPTIONS) return;
        caption_t *c = &s->captions[s->caption_count++];
        c->due = get32(m + 8); c->large = m[12] != 0U;
        copy_text(s, c->text, sizeof(c->text), m + 14, m[13]);
        break;
    }
    case DOWN_MARKS: if (length >= 9U && get16(m + 2) == s->epoch) { s->marks = m[8] & 3U; s->waiting = false; } break;
    case DOWN_PING:
        put32(up + 8, s->host->monotonic_ms());
        (void)send_up(s, up, UP_PONG, get32(m + 4), 12U);
        break;
    case DOWN_SINK: /* throughput probe: seq 0 resets, flag 1 requests totals */
        if (get32(m + 4) == 0U) { s->sink_bytes = s->sink_messages = 0; s->sink_start = s->host->monotonic_ms(); }
        s->sink_bytes += length; s->sink_messages++;
        if (length > HEADER && (m[8] & 1U)) {
            put32(up + 8, s->sink_bytes); put32(up + 12, s->sink_messages); put32(up + 16, s->host->monotonic_ms() - s->sink_start);
            (void)send_up(s, up, UP_SINK, get32(m + 4), 20U);
        }
        break;
    case DOWN_BENCH:
        if (length < 12U || m[8] < BENCH_FULL || m[8] > BENCH_HEAP) return;
        s->bench = m[8]; s->bench_count = get16(m + 10); s->bench_done = 0; s->bench_busy = 0;
        if (s->bench_count == 0U || s->bench_count > 600U) s->bench_count = 60U;
        s->bench_start = s->host->monotonic_ms();
        break;
    default: break;
    }
}

static bool on_event(void *context, const gm_plugin_event_t *e)
{
    player_t *s = context;
    if (e == NULL) return false;
    if (e->type == GM_PLUGIN_EVENT_BT_MESSAGE) {
        if (e->data.bt.channel != CHANNEL_DOWN) return false;
        on_message(s, e->data.bt.data, e->data.bt.length);
        return true;
    }
    if (e->type == GM_PLUGIN_EVENT_BUTTON) return on_button(s, e->data.button.button, e->data.button.action);
    if (e->type == GM_PLUGIN_EVENT_CONNECTION) {
        s->connected = e->data.connection.connected;
        if (!s->connected) { drop_queue(s); s->waiting = false; }
        else { s->heard_at = s->host->monotonic_ms(); send_info(s); }
        return true;
    }
    if (e->type == GM_PLUGIN_EVENT_IMU_GESTURE && (s->options & OPTION_GESTURES) && e->data.imu_gesture.active) {
        switch (e->data.imu_gesture.gesture) {
        case GM_PLUGIN_IMU_GESTURE_RIGHT: act(s, CONTROL_NEXT, true); return true;
        case GM_PLUGIN_IMU_GESTURE_LEFT: act(s, CONTROL_PREVIOUS, true); return true;
        case GM_PLUGIN_IMU_GESTURE_NOD: act(s, CONTROL_TOGGLE, true); return true;
        default: return false;
        }
    }
    return false;
}

static void on_loop(void *context, uint32_t elapsed_ms)
{
    player_t *s = context;
    uint32_t now;
    (void)elapsed_ms;
    s->loops++;
    if (!s->running || s->exiting) return;
    if (s_call_ui.redraw_pending) { s_call_ui.redraw_pending = false; repaint_soon(s); }
    if (s->bench != BENCH_NONE) bench_step(s);
    else { play_frames(s); render(s); }
    now = s->host->monotonic_ms();
    if (s->connected && now - s->report_at >= (s->state == STATE_PLAYING || s->state == STATE_LOADING || s->state == STATE_BUFFERING ? 100U : 1000U)) { s->report_at = now; send_report(s, now); }
}

static void release(player_t *s)
{
    s->host->free(s->arena); s->arena = NULL; s->arena_size = 0;
    free_picture(s); s->have_picture = false;
}

static void on_stop(void *context)
{
    player_t *s = context;
    if (!s->running) return;
    if (!s->exiting) send_control(s, CONTROL_EXIT);
    apply_options(s, 0);
    s->running = false;
    example_call_ui_stop(&s_call_ui);
    if (s->ui != NULL) { gm_plugin_lvgl_obj_t *root = s->ui->root_get(); if (root != NULL) s->ui->obj_clean(root); }
    s->screen = s->chip = s->message = NULL;
    release(s);
}

static gm_plugin_result_t on_start(void *context)
{
    player_t *s = context;
    gm_plugin_result_t result;
    if (s->host->display_get_info(&s->display) != GM_PLUGIN_OK || s->display.pixel_format != GM_PLUGIN_PIXEL_GRAY_4 ||
        s->display.width < 400U || s->display.height < 200U) return GM_PLUGIN_ENOTSUP;
    result = example_call_ui_start(&s_call_ui);
    if (result != GM_PLUGIN_OK) return result;
    s->running = true; s->exiting = false; s->connected = true; s->state = STATE_IDLE;
    s->heard = s->waiting = s->notice = s->epoch_frame = s->covered = s->blanked = false; s->detail[0] = 0;
    s->options = 0; s->raw_active = false; s->bench = BENCH_NONE;
    s->caption_count = 0; s->caption_on = false; s->focus = 0; s->marks = 0; s->clip = s->display.height;
    s->epoch = 0; s->smooth = true; s->draw_average = 0; s->width = s->height = 0; s->min_slack = INT32_MAX;
    s->rx_frames = s->rx_bytes = s->presented = s->skipped = s->dropped = s->decode_ms = s->blit_ms = s->loops = 0;
    s->last_scroll = s->host->monotonic_ms() - SCROLL_DEBOUNCE_MS;
    s->started = s->torn = false; drop_queue(s);
    /* Take the largest jitter buffer that fits; the phone adapts to the size. */
    for (s->arena_size = 49152U; s->arena_size >= 24576U; s->arena_size -= 8192U)
        if ((s->arena = s->host->alloc(s->arena_size)) != NULL) break;
    if (s->arena == NULL || !build_ui(s)) {
        s->exiting = true; on_stop(s);
        return GM_PLUGIN_ENOMEM;
    }
    repaint_soon(s);
    send_info(s);
    return GM_PLUGIN_OK;
}

static void on_suspend(void *context)
{
    player_t *s = context;
    send_control(s, CONTROL_SUSPEND);
    drop_queue(s);
    s->running = false;
}

static void on_resume(void *context)
{
    player_t *s = context;
    s->running = true;
    /* The Host restores a paused subscription; subscribing again is allowed. */
    s->raw_active = false;
    apply_options(s, s->options);
    s->heard_at = s->host->monotonic_ms();
    repaint_soon(s);
    send_control(s, CONTROL_RESUME);
}

gm_plugin_result_t gm_plugin_entry(const gm_plugin_host_api_t *host, gm_plugin_descriptor_t *plugin)
{
    const gm_plugin_capabilities_t required = GM_PLUGIN_CAP_BLUETOOTH | GM_PLUGIN_CAP_DISPLAY_BITMAP | GM_PLUGIN_CAP_BUTTON;
    if (host == NULL || plugin == NULL || host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE ||
        plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->abi_version, GM_PLUGIN_ABI_MIN_VERSION) ||
        (host->capabilities & required) != required || host->log == NULL || host->monotonic_ms == NULL ||
        host->alloc == NULL || host->free == NULL || host->display_get_info == NULL || host->bt_send == NULL ||
        host->app_exit == NULL || host->graphics.lvgl == NULL || host->graphics.framebuffer.lock == NULL ||
        host->graphics.framebuffer.unlock == NULL || host->extension_get == NULL) return GM_PLUGIN_ENOTSUP;
    if (host->graphics.lvgl->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->graphics.lvgl->api_version, GM_PLUGIN_LVGL_API_MIN_VERSION)) return GM_PLUGIN_EVERSION;
    player.host = host; player.ui = host->graphics.lvgl; s_call_ui.host = host;
    (void)gm_plugin_libc_get(host, &player.libc);
    (void)gm_plugin_input_get(host, &player.input);
    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION;
    plugin->context = &player;
    plugin->on_start = on_start; plugin->on_stop = on_stop;
    plugin->on_suspend = on_suspend; plugin->on_resume = on_resume;
    plugin->on_loop = on_loop; plugin->on_event = on_event;
    return GM_PLUGIN_OK;
}
