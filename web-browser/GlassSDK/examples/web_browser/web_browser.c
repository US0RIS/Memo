/* Source Web Browser: lays out and scrolls pages that the phone sends, either as text blocks in
 * the glasses' own font or as compressed picture strips, and sends the user's choices back.
 * Protocol: README.md. Phone side: PhoneSDK/examples/web-browser/protocol.js */
#include "../common/call_ui.h"
#include "gm_plugin.h"
#include "gm_plugin_input.h"
#include "gm_plugin_libc.h"
#include "gm_plugin_lvgl_api.h"
#include "strip_decode.h"

#define CHANNEL_DOWN 0x5742U
#define CHANNEL_UP 0x5743U
#define PROTOCOL 1U
#define HEADER 8U
#define SLOTS 96U          /* blocks kept; block i lives in slot i % SLOTS */
#define SPANS 12U          /* links inside one block */
#define TEXT_MAX 700U
#define LABELS 20U         /* text objects for the visible blocks */
#define PICTURES 2U
#define PICTURE_BYTES (64U + 160U * 200U)
#define STRIP_ROWS 32U
#define STRIPS 14U
#define STRIP_MIN 12U      /* a full screen touches 12 strips */
#define TARGETS 160U
#define ITEMS 40U
#define PANEL_BYTES 3072U
#define ROWS 8U
#define ENTRY_BYTES 240U
#define KEYS 24U
#define MARGIN 20
#define INDENT 24
#define PANEL_X 60
#define EDGE_ROUND 14      /* corners of the window's outline */
#define NOTE_MS 2200U
#define WHEEL_MS 60U
#define KEY_STEP_MS 90U
#define VIEW_MS 80U
#define SILENT_MS 8000U
enum { LEVEL_BLACK = 0, LEVEL_LINE = 4, LEVEL_SECONDARY = 10, LEVEL_PRIMARY = 15 };

enum { DOWN_HELLO = 1, DOWN_PAGE, DOWN_BLOCK, DOWN_STRIP, DOWN_TARGETS, DOWN_STATUS, DOWN_PANEL, DOWN_ENTRY, DOWN_GO, DOWN_SETTINGS, DOWN_PING, DOWN_PICTURE, DOWN_SUGGEST };
enum { UP_INFO = 1, UP_VIEW, UP_ACTION, UP_PONG, UP_TEXT, UP_INPUT };
/* What a control does. The phone sends one of these for every input in INPUT_*. */
enum { ACT_NONE, ACT_SCROLL_DOWN, ACT_SCROLL_UP, ACT_PAGE_DOWN, ACT_PAGE_UP, ACT_PRESS, ACT_BACK, ACT_MENU, ACT_EXIT, ACT_CURSOR, ACT_CENTER, ACT_FORWARD, ACT_RELOAD, ACT_ADDRESS, ACT_TABS, ACT_MODE, ACT_COUNT };
/* Only sent up: a link or a panel row was chosen, a panel was closed. */
enum { SEND_LINK = 32, SEND_ITEM, SEND_CLOSE, SEND_SUSPEND, SEND_RESUME };
enum { INPUT_WHEEL_DOWN, INPUT_WHEEL_UP, INPUT_PRESS, INPUT_DOUBLE, INPUT_TRIPLE, INPUT_LONG, INPUT_BACK, INPUT_MENU, INPUT_NEXT, INPUT_PREVIOUS, INPUT_HEAD_LEFT, INPUT_HEAD_RIGHT, INPUT_NOD, INPUT_COUNT };
enum { MODE_NONE, MODE_TEXT, MODE_PICTURE };
enum { KIND_TEXT, KIND_TITLE, KIND_HEADING, KIND_ITEM, KIND_QUOTE, KIND_CODE, KIND_PICTURE, KIND_RULE, KIND_ROW, KIND_NOTE, KIND_COUNT };
enum { PAGE_PICK = 1 }; /* the page is a list of things to choose, so picking starts at once */
enum { SET_LARGE = 1, SET_RAW_INPUT = 2, SET_GESTURES = 4, SET_CURSOR = 8, SET_AIRY = 16, SET_SWAP_X = 32, SET_SWAP_Y = 64 };
enum { ENTRY_SECRET = 1 };

typedef struct { uint16_t from, to, link; } span_t;
typedef struct {
    uint32_t index;
    char *text; /* spans follow the text in the same allocation */
    span_t *spans;
    int16_t height;
    uint8_t kind, count;
    uint16_t picture_w, picture_h;
} block_t;
typedef struct { uint32_t index; uint8_t *data; uint16_t w, h; } picture_t;
typedef struct { uint16_t link, x, w, h; uint32_t y; } target_t;
typedef gm_plugin_lvgl_obj_t obj_t;

typedef struct {
    const gm_plugin_host_api_t *host;
    const gm_plugin_lvgl_api_t *ui;
    const gm_plugin_libc_extension_api_t *libc;
    const gm_plugin_input_extension_api_t *input;
    gm_plugin_display_info_t display;
    strip_t *coder;
    /* page */
    uint8_t mode, page_flags;
    uint16_t epoch;
    uint32_t total;            /* blocks, or picture rows */
    block_t block[SLOTS];
    uint32_t top; int32_t offset; /* first visible block and the pixels of it above the screen */
    picture_t picture[PICTURES];
    uint8_t *strip[STRIPS]; uint32_t strip_index[STRIPS]; uint8_t strips;
    target_t target[TARGETS]; uint16_t targets;
    uint32_t y;                /* first visible picture row */
    /* choosing */
    bool picking; uint32_t pick_block; uint16_t pick_span; /* span, or index into target[] */
    /* head cursor */
    bool cursor; int32_t cursor_x, cursor_y; /* 1/256 pixel */ int32_t drift_x, drift_y; uint8_t speed; uint32_t imu_at;
    int32_t drawn_x, drawn_y; bool drawn;
    /* panel */
    char *panel; uint16_t item[ITEMS]; uint8_t items, choice, first_row, panel_id; bool panel_open;
    /* text entry */
    bool entry_open, shift; uint8_t entry_id, entry_flags, group, key; char entry[ENTRY_BYTES]; uint16_t entry_length;
    char suggestion[3][64]; uint8_t suggestions;
    /* settings */
    uint8_t settings, scroll_step, map[INPUT_COUNT];
    /* objects */
    obj_t *screen, *label[LABELS], *image[PICTURES], *focus, *bar, *pointer;
    obj_t *panel_box, *panel_title, *panel_focus, *panel_row[ROWS], *panel_more;
    obj_t *entry_box, *entry_title, *entry_text, *entry_hint, *keys[KEYS], *key_focus;
    obj_t *note, *note_text, *message, *headline, *body;
    char note_line[96], title[96];
    uint32_t note_at, view_at, scroll_at, heard_at; uint16_t note_width;
    bool note_on, note_stays, dirty, repaint, view_dirty, heard, connected, running, exiting, raw_active, covered;
    uint32_t repaint_until, painted_at;
    uint32_t bytes, damaged, busy_ms;
} browser_t;

static browser_t browser;
static example_call_ui_t s_call_ui;

static uint16_t get16(const uint8_t *p) { return (uint16_t)(p[0] | (uint16_t)p[1] << 8); }
static uint32_t get32(const uint8_t *p) { return (uint32_t)get16(p) | (uint32_t)get16(p + 2) << 16; }
static void put16(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void put32(uint8_t *p, uint32_t v) { put16(p, v); put16(p + 2, v >> 16); }
static int32_t clamp(int32_t v, int32_t low, int32_t high) { return v < low ? low : v > high ? high : v; }

/* part * room / whole without 64-bit division, which the glasses do not provide */
static uint32_t portion(uint32_t part, uint32_t whole, uint32_t room)
{
    while (whole >= (UINT32_C(1) << 21)) { whole >>= 1; part >>= 1; }
    return whole != 0U ? part * room / whole : 0U;
}

static void copy_bytes(browser_t *s, void *to, const void *from, uint32_t n)
{
    if (s->libc != NULL) { (void)s->libc->memcpy(to, from, n); return; }
    for (uint32_t i = 0; i < n; ++i) ((uint8_t *)to)[i] = ((const uint8_t *)from)[i];
}

/* Copies text, drops control characters and never cuts a UTF-8 character. */
static uint32_t copy_text(char *to, uint32_t room, const uint8_t *from, uint32_t n)
{
    uint32_t used = 0;
    if (n >= room) { n = room - 1U; while (n > 0U && (from[n] & 0xC0U) == 0x80U) --n; }
    for (uint32_t i = 0; i < n; ++i) if (from[i] >= 32U || from[i] == '\n') to[used++] = (char)from[i];
    to[used] = 0;
    return used;
}

static void send_up(browser_t *s, uint8_t *m, uint8_t op, uint32_t length)
{
    m[0] = PROTOCOL; m[1] = op; put16(m + 2, s->epoch); put32(m + 4, 0);
    if (s->host->bt_send(CHANNEL_UP, m, length) != GM_PLUGIN_OK) s->host->log("browser: message %u not sent", (unsigned)op);
}

static void send_action(browser_t *s, uint8_t action, uint32_t value, uint8_t id)
{
    uint8_t m[14] = {0};
    m[8] = action; m[9] = id; put32(m + 10, value);
    send_up(s, m, UP_ACTION, sizeof(m));
}

/* ---- objects -------------------------------------------------------------- */
static void style(browser_t *s, obj_t *o, gm_plugin_lvgl_style_prop_t key, int32_t value)
{
    s->ui->style_set(o, key, gm_plugin_lvgl_style_number(value), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}
static void shade(browser_t *s, obj_t *o, gm_plugin_lvgl_style_prop_t key, uint8_t level)
{
    s->ui->style_set(o, key, gm_plugin_lvgl_style_color((uint8_t)(level * 17U)), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}
static void show(browser_t *s, obj_t *o, bool visible)
{
    if (o == NULL) return;
    if (visible) s->ui->obj_clear_flag(o, GM_PLUGIN_LVGL_FLAG_HIDDEN); else s->ui->obj_add_flag(o, GM_PLUGIN_LVGL_FLAG_HIDDEN);
}
static void place(browser_t *s, obj_t *o, int32_t x, int32_t y, int32_t w, int32_t h)
{
    s->ui->obj_set_pos(o, (int16_t)x, (int16_t)y);
    s->ui->obj_set_size(o, (int16_t)(w < 1 ? 1 : w), (int16_t)(h < 1 ? 1 : h));
}
static obj_t *make_box(browser_t *s, obj_t *parent, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t fill, uint8_t border, int32_t radius)
{
    static const uint8_t padding[] = {GM_PLUGIN_LVGL_STYLE_PAD_TOP, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM, GM_PLUGIN_LVGL_STYLE_PAD_LEFT, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT};
    obj_t *o = parent != NULL ? s->ui->obj_create(parent) : NULL;
    if (o == NULL) return NULL;
    place(s, o, x, y, w, h);
    for (uint32_t i = 0; i < sizeof(padding); ++i) style(s, o, padding[i], 0);
    shade(s, o, GM_PLUGIN_LVGL_STYLE_BG_COLOR, fill);
    style(s, o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_COVER);
    shade(s, o, GM_PLUGIN_LVGL_STYLE_BORDER_COLOR, border);
    style(s, o, GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH, border != 0U ? 2 : 0);
    style(s, o, GM_PLUGIN_LVGL_STYLE_RADIUS, radius);
    s->ui->obj_clear_flag(o, GM_PLUGIN_LVGL_FLAG_SCROLLABLE);
    return o;
}
static const gm_plugin_lvgl_font_t *font_of(const browser_t *s, bool large) { return large ? s->ui->font_large : s->ui->font_default; }
static void set_font(browser_t *s, obj_t *o, bool large)
{
    gm_plugin_lvgl_style_value_t font = {0};
    font.ptr = font_of(s, large);
    s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_TEXT_FONT, font, GM_PLUGIN_LVGL_SELECTOR_MAIN);
}
static obj_t *make_label(browser_t *s, obj_t *parent, bool large, uint8_t level, gm_plugin_lvgl_label_mode_t mode)
{
    obj_t *o = parent != NULL ? s->ui->label_create(parent) : NULL;
    if (o == NULL) return NULL;
    set_font(s, o, large);
    shade(s, o, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, level);
    s->ui->label_set_long_mode(o, mode);
    s->ui->label_set_text(o, "");
    return o;
}
static int32_t natural(const browser_t *s, bool large) { return s->ui->font_get_line_height(font_of(s, large)); }
static int32_t text_width(browser_t *s, const char *text)
{
    gm_plugin_lvgl_point_t size = {0, 0};
    s->ui->text_get_size(&size, text, s->ui->font_default, 0, 0, 2000, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    return size.x;
}

static bool build_ui(browser_t *s)
{
    const int32_t w = s->display.width, h = s->display.height, line = natural(s, false);
    obj_t *root = s->ui->root_get();
    if (root == NULL) return false;
    s->ui->obj_clean(root);
    s->screen = make_box(s, root, 0, 0, w, h, LEVEL_BLACK, 0, 0);
    s->focus = make_box(s, s->screen, 0, 0, 10, 10, LEVEL_BLACK, LEVEL_PRIMARY, 8);
    for (uint32_t i = 0; i < LABELS; ++i) {
        if ((s->label[i] = make_label(s, s->screen, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_LABEL_WRAP)) == NULL) return false;
        s->ui->style_set(s->label[i], GM_PLUGIN_LVGL_STYLE_BG_COLOR, gm_plugin_lvgl_style_color(255), GM_PLUGIN_LVGL_SELECTOR_SELECTED);
        s->ui->style_set(s->label[i], GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, gm_plugin_lvgl_style_color(0), GM_PLUGIN_LVGL_SELECTOR_SELECTED);
    }
    s->bar = make_box(s, s->screen, w - 9, 0, 3, 20, LEVEL_LINE, 0, 0);
    s->pointer = make_box(s, s->screen, 0, 0, 14, 14, LEVEL_BLACK, LEVEL_PRIMARY, 7);
    /* A list over the page: menu, tabs, bookmarks, choices of a form. */
    s->panel_box = make_box(s, root, PANEL_X, 0, w - 2 * PANEL_X, h, LEVEL_BLACK, LEVEL_LINE, 12);
    s->panel_title = make_label(s, s->panel_box, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_LABEL_DOT);
    s->panel_more = make_label(s, s->panel_box, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_LABEL_DOT);
    s->panel_focus = make_box(s, s->panel_box, 0, 0, 10, 10, LEVEL_BLACK, LEVEL_PRIMARY, 8);
    for (uint32_t i = 0; i < ROWS; ++i) if ((s->panel_row[i] = make_label(s, s->panel_box, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_LABEL_DOT)) == NULL) return false;
    s->entry_box = make_box(s, root, 0, 0, w, h, LEVEL_BLACK, 0, 0);
    s->entry_title = make_label(s, s->entry_box, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_LABEL_DOT);
    s->entry_text = make_label(s, s->entry_box, true, LEVEL_PRIMARY, GM_PLUGIN_LVGL_LABEL_CLIP);
    s->entry_hint = make_label(s, s->entry_box, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_LABEL_DOT);
    s->key_focus = make_box(s, s->entry_box, 0, 0, 10, 10, LEVEL_BLACK, LEVEL_PRIMARY, 8);
    for (uint32_t i = 0; i < KEYS; ++i) if ((s->keys[i] = make_label(s, s->entry_box, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_LABEL_DOT)) == NULL) return false;
    s->message = make_box(s, root, 0, 0, w, h, LEVEL_BLACK, 0, 0);
    s->headline = make_label(s, s->message, true, LEVEL_PRIMARY, GM_PLUGIN_LVGL_LABEL_WRAP);
    s->body = make_label(s, s->message, false, LEVEL_SECONDARY, GM_PLUGIN_LVGL_LABEL_WRAP);
    s->note = make_box(s, root, 0, h - line - 12, 200, line + 12, LEVEL_BLACK, LEVEL_LINE, 8);
    s->note_text = make_label(s, s->note, false, LEVEL_PRIMARY, GM_PLUGIN_LVGL_LABEL_DOT);
    /* Black is see-through, so only this outline shows where the window is. It stays on top. */
    obj_t *const edge = make_box(s, root, 0, 0, w, h, LEVEL_BLACK, LEVEL_SECONDARY, EDGE_ROUND);
    if (edge == NULL) return false;
    style(s, edge, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_TRANSPARENT);
    if (s->focus == NULL || s->bar == NULL || s->pointer == NULL || s->panel_title == NULL || s->panel_more == NULL || s->panel_focus == NULL || s->entry_title == NULL ||
        s->entry_text == NULL || s->entry_hint == NULL || s->key_focus == NULL || s->headline == NULL || s->body == NULL || s->note_text == NULL) return false;
    style(s, s->headline, GM_PLUGIN_LVGL_STYLE_TEXT_ALIGN, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    style(s, s->body, GM_PLUGIN_LVGL_STYLE_TEXT_ALIGN, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    for (uint32_t i = 0; i < PICTURES; ++i) s->image[i] = NULL;
    s->dirty = true;
    return true;
}

/* ---- text page ------------------------------------------------------------ */
static bool large_block(const browser_t *s, uint8_t kind) { return kind == KIND_TITLE || ((s->settings & SET_LARGE) != 0U && kind != KIND_NOTE && kind != KIND_CODE); }
static int32_t line_space(const browser_t *s, bool large) { return (s->settings & SET_AIRY) != 0U ? natural(s, large) / 6 + 4 : 2; }
static int32_t block_x(uint8_t kind) { return MARGIN + (kind == KIND_ITEM || kind == KIND_QUOTE || kind == KIND_CODE ? INDENT : kind == KIND_ROW ? 10 : 0); }
static int32_t block_w(const browser_t *s, uint8_t kind) { return (int32_t)s->display.width - 2 * MARGIN - (block_x(kind) - MARGIN) - (kind == KIND_ROW ? 10 : 0); }
static int32_t gap_before(uint8_t kind) { return kind == KIND_TITLE ? 6 : kind == KIND_HEADING ? 16 : kind == KIND_ROW ? 6 : kind == KIND_ITEM ? 4 : 10; }

static block_t *block_at(browser_t *s, uint32_t index)
{
    block_t *b = &s->block[index % SLOTS];
    return b->text != NULL && b->index == index ? b : NULL;
}

/* Height of a block with the space above it. */
static void measure(browser_t *s, block_t *b)
{
    const bool large = large_block(s, b->kind);
    gm_plugin_lvgl_point_t size = {0, 0};
    int32_t h;
    if (b->kind == KIND_RULE) h = 2;
    else if (b->kind == KIND_PICTURE && b->picture_h != 0U) h = b->picture_h;
    else {
        s->ui->text_get_size(&size, b->text, font_of(s, large), 0, (int16_t)line_space(s, large), (int16_t)block_w(s, b->kind), GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
        h = size.y > 0 ? size.y : natural(s, large);
        if (b->kind == KIND_ROW) h += 8;
    }
    b->height = (int16_t)clamp(h + gap_before(b->kind), 1, 30000);
}

static void free_page(browser_t *s)
{
    for (uint32_t i = 0; i < SLOTS; ++i) { s->host->free(s->block[i].text); s->block[i].text = NULL; }
    for (uint32_t i = 0; i < PICTURES; ++i) {
        if (s->image[i] != NULL) { s->ui->obj_delete(s->image[i]); s->image[i] = NULL; }
        s->host->free(s->picture[i].data); s->picture[i].data = NULL;
    }
    for (uint32_t i = 0; i < STRIPS; ++i) { s->host->free(s->strip[i]); s->strip[i] = NULL; s->strip_index[i] = UINT32_MAX; }
    s->strips = 0; s->targets = 0;
}

static void settle(browser_t *s)
{
    const int32_t h = s->display.height;
    if (s->mode == MODE_PICTURE) { if (s->total <= (uint32_t)h) s->y = 0; else if (s->y > s->total - (uint32_t)h) s->y = s->total - (uint32_t)h; return; }
    block_t *b;
    while (s->offset < 0) {
        if (s->top == 0U || (b = block_at(s, s->top - 1U)) == NULL) { s->offset = 0; break; }
        s->top--; s->offset += b->height;
    }
    while ((b = block_at(s, s->top)) != NULL && s->offset >= b->height && s->top + 1U < s->total && block_at(s, s->top + 1U) != NULL) { s->offset -= b->height; s->top++; }
    if (b == NULL) { s->offset = 0; return; }
    if (s->offset >= b->height) s->offset = b->height - 1;
    /* Do not scroll past the last line. */
    int32_t below = -s->offset;
    for (uint32_t i = s->top; i < s->total && below < h; ++i) { if ((b = block_at(s, i)) == NULL) return; below += b->height; }
    if (below >= h - 12) return;
    s->offset -= h - 12 - below;
    while (s->offset < 0) {
        if (s->top == 0U || (b = block_at(s, s->top - 1U)) == NULL) { s->offset = 0; return; }
        s->top--; s->offset += b->height;
    }
}

/* Top edge of a block on the screen. Returns false if it is not laid out. */
static bool block_y(browser_t *s, uint32_t index, int32_t *y)
{
    int32_t at = -s->offset;
    if (index < s->top) {
        for (uint32_t i = s->top; i > index;) { const block_t *b = block_at(s, --i); if (b == NULL) return false; at -= b->height; }
    } else for (uint32_t i = s->top; i < index; ++i) { const block_t *b = block_at(s, i); if (b == NULL) return false; at += b->height; }
    *y = at;
    return true;
}

static picture_t *picture_of(browser_t *s, uint32_t index)
{
    for (uint32_t i = 0; i < PICTURES; ++i) if (s->picture[i].data != NULL && s->picture[i].index == index) return &s->picture[i];
    return NULL;
}

static void draw_text(browser_t *s)
{
    const int32_t h = s->display.height, w = s->display.width;
    uint32_t used = 0, index = s->top;
    bool focused = false, shown[PICTURES] = {false};
    int32_t y = -s->offset;
    for (; index < s->total && y < h && used < LABELS; ++index) {
        const block_t *b = block_at(s, index);
        if (b == NULL) break;
        const int32_t gap = gap_before(b->kind), x = block_x(b->kind), bw = block_w(s, b->kind);
        const bool large = large_block(s, b->kind), picked = s->picking && index == s->pick_block;
        obj_t *o = s->label[used++];
        picture_t *p = b->kind == KIND_PICTURE ? picture_of(s, index) : NULL;
        if (p != NULL) {
            const uint32_t i = (uint32_t)(p - s->picture);
            const gm_plugin_lvgl_image_dsc_t source = {.struct_size = sizeof(source), .data = p->data, .data_size = 64U + (uint32_t)(p->w + 1U) / 2U * p->h, .width = p->w, .height = p->h, .format = GM_PLUGIN_LVGL_IMAGE_INDEXED_4BIT};
            if (s->image[i] == NULL) s->image[i] = s->ui->image_create(s->screen, &source); else (void)s->ui->image_set_source(s->image[i], &source);
            if (s->image[i] != NULL) { s->ui->obj_set_pos(s->image[i], (int16_t)((w - p->w) / 2), (int16_t)(y + gap)); show(s, s->image[i], true); shown[i] = true; }
        }
        show(s, o, p == NULL || s->image[p - s->picture] == NULL);
        set_font(s, o, large);
        style(s, o, GM_PLUGIN_LVGL_STYLE_TEXT_LINE_SPACE, line_space(s, large));
        shade(s, o, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, b->kind == KIND_NOTE || b->kind == KIND_PICTURE || b->kind == KIND_QUOTE ? LEVEL_SECONDARY : LEVEL_PRIMARY);
        place(s, o, x, y + gap + (b->kind == KIND_ROW ? 4 : 0), bw, b->height - gap - (b->kind == KIND_ROW ? 8 : 0));
        s->ui->label_set_text(o, b->kind == KIND_RULE ? "" : b->text);
        s->ui->label_set_selection_start(o, GM_PLUGIN_LVGL_TEXT_SELECTION_OFF);
        s->ui->label_set_selection_end(o, GM_PLUGIN_LVGL_TEXT_SELECTION_OFF);
        if (picked && s->pick_span < b->count) {
            const span_t *span = &b->spans[s->pick_span];
            /* A whole row gets an outline; a link inside a sentence is shown inverted. */
            if (b->kind == KIND_ROW || b->kind == KIND_PICTURE) { focused = true; place(s, s->focus, x - 10, y + gap, bw + 20, b->height - gap); }
            else { s->ui->label_set_selection_start(o, span->from); s->ui->label_set_selection_end(o, span->to); }
        }
        y += b->height;
    }
    for (; used < LABELS; ++used) show(s, s->label[used], false);
    for (uint32_t i = 0; i < PICTURES; ++i) if (!shown[i]) show(s, s->image[i], false);
    show(s, s->focus, focused);
    show(s, s->bar, s->total > 1U);
    if (s->total > 1U) place(s, s->bar, w - 9, 12 + (int32_t)portion(s->top, s->total, (uint32_t)(h - 48)), 3, 24);
}

/* ---- picture page --------------------------------------------------------- */
static uint8_t *strip_for(browser_t *s, uint32_t index)
{
    const uint32_t slot = s->strips != 0U ? index % s->strips : 0U;
    return s->strips != 0U && s->strip_index[slot] == index ? s->strip[slot] : NULL;
}

static void dot(const gm_plugin_framebuffer_surface_t *f, int32_t x, int32_t y, uint8_t level)
{
    if (x < 0 || x >= (int32_t)f->width || y < (int32_t)f->y || y >= (int32_t)f->y + (int32_t)f->height) return;
    uint8_t *p = f->pixels + ((uint32_t)y - f->y) * f->stride + ((uint32_t)x >> 1);
    *p = (x & 1) != 0 ? (uint8_t)((*p & 0xF0U) | level) : (uint8_t)((*p & 0x0FU) | level << 4);
}

static void frame_rect(const gm_plugin_framebuffer_surface_t *f, int32_t x, int32_t y, int32_t w, int32_t h)
{
    /* Bright line with a dark one on each side, so that it stands out on any page. */
    for (int32_t t = 0; t < 4; ++t) {
        const uint8_t level = t == 0 || t == 3 ? LEVEL_BLACK : LEVEL_PRIMARY;
        const int32_t x0 = x - 4 + t, y0 = y - 4 + t, x1 = x + w + 3 - t, y1 = y + h + 3 - t;
        for (int32_t i = x0; i <= x1; ++i) { dot(f, i, y0, level); dot(f, i, y1, level); }
        for (int32_t i = y0; i <= y1; ++i) { dot(f, x0, i, level); dot(f, x1, i, level); }
    }
}

/* The same outline as the LVGL one, for pages painted straight into the framebuffer. */
static void window_edge(const gm_plugin_framebuffer_surface_t *f, int32_t w, int32_t h)
{
    const int32_t r = EDGE_ROUND, first = f->y, last = (int32_t)f->y + (int32_t)f->height;
    for (int32_t y = first; y < last && y < h; ++y) {
        const int32_t down = y < h - 1 - y ? y : h - 1 - y;
        if (down < 2) for (int32_t x = r; x < w - r; ++x) dot(f, x, y, LEVEL_SECONDARY);
        if (down >= r) { for (int32_t x = 0; x < 2; ++x) { dot(f, x, y, LEVEL_SECONDARY); dot(f, w - 1 - x, y, LEVEL_SECONDARY); } continue; }
        for (int32_t x = 0; x < r; ++x) {
            const int32_t a = 2 * (r - x) - 1, b = 2 * (r - down) - 1, d = a * a + b * b;
            if (d < 4 * (r - 2) * (r - 2)) continue;
            const uint8_t level = d <= 4 * r * r ? LEVEL_SECONDARY : LEVEL_BLACK;
            dot(f, x, y, level); dot(f, w - 1 - x, y, level);
        }
    }
}

static bool draw_picture(browser_t *s, int32_t from, int32_t to)
{
    const uint32_t w = s->display.width, h = s->display.height;
    uint32_t y = (uint32_t)clamp(from, 0, (int32_t)h);
    const uint32_t stop = (uint32_t)clamp(to, 0, (int32_t)h);
    while (y < stop) {
        gm_plugin_framebuffer_surface_t f;
        if (s->host->graphics.framebuffer.lock((uint16_t)y, &f) != GM_PLUGIN_OK) return false;
        const uint32_t end = (uint32_t)f.y + f.height < stop ? (uint32_t)f.y + f.height : stop;
        if (end <= y || f.width < w) { (void)s->host->graphics.framebuffer.unlock(NULL, false); return false; }
        const gm_plugin_rect_t dirty = {.x = 0, .y = (int16_t)y, .width = (uint16_t)w, .height = (uint16_t)(end - y)};
        for (; y < end; ++y) {
            uint8_t *row = f.pixels + (y - f.y) * f.stride;
            const uint32_t line = s->y + y;
            const uint8_t *strip = line < s->total ? strip_for(s, line / STRIP_ROWS) : NULL;
            if (strip != NULL) copy_bytes(s, row, strip + line % STRIP_ROWS * (w / 2U), w / 2U);
            else for (uint32_t x = 0; x < w / 2U; ++x) row[x] = 0;
            if (s->total > h) { /* position */
                const uint32_t at = 12U + portion(s->y, s->total - h, h - 48U);
                if (y >= at && y < at + 24U) row[w / 2U - 4U] = LEVEL_LINE * 17U;
            }
        }
        window_edge(&f, (int32_t)w, (int32_t)h);
        if (s->picking && s->pick_span < s->targets) {
            const target_t *t = &s->target[s->pick_span];
            frame_rect(&f, t->x, (int32_t)t->y - (int32_t)s->y, t->w, t->h);
        }
        if (s->cursor) {
            const int32_t cx = s->cursor_x / 256, cy = s->cursor_y / 256;
            for (int32_t dy = -7; dy <= 7; ++dy) for (int32_t dx = -7; dx <= 7; ++dx) {
                const int32_t d = dx * dx + dy * dy;
                if (d <= 50) dot(&f, cx + dx, cy + dy, d > 36 || d < 16 ? LEVEL_BLACK : LEVEL_PRIMARY);
            }
        }
        (void)s->host->graphics.framebuffer.unlock(&dirty, end >= stop);
    }
    return true;
}

/* ---- panel ---------------------------------------------------------------- */
static void draw_panel(browser_t *s)
{
    const int32_t h = s->display.height, w = (int32_t)s->display.width - 2 * PANEL_X, line = natural(s, false), step = line + 8;
    const int32_t head = line + 14, room = clamp((h - head - 8) / step, 1, (int32_t)ROWS);
    if (s->choice < s->first_row) s->first_row = s->choice;
    if (s->choice >= s->first_row + room) s->first_row = (uint8_t)(s->choice - room + 1);
    const int32_t rows = s->items < room ? s->items : room, height = head + rows * step + 10, y = (h - height) / 2;
    place(s, s->panel_box, PANEL_X, y, w, height);
    place(s, s->panel_title, MARGIN, 8, w - 2 * MARGIN - 90, line);
    s->ui->label_set_text(s->panel_title, s->panel);
    char count[12]; uint32_t n = 0;
    if (s->items > room) {
        const uint32_t a = s->choice + 1U, b = s->items;
        if (a > 9U) count[n++] = (char)('0' + a / 10U);
        count[n++] = (char)('0' + a % 10U); count[n++] = '/';
        if (b > 9U) count[n++] = (char)('0' + b / 10U);
        count[n++] = (char)('0' + b % 10U);
    }
    count[n] = 0;
    place(s, s->panel_more, w - MARGIN - 70, 8, 66, line);
    s->ui->label_set_text(s->panel_more, count);
    for (int32_t i = 0; i < (int32_t)ROWS; ++i) {
        const int32_t item = s->first_row + i, at = head + i * step;
        show(s, s->panel_row[i], i < rows);
        if (i >= rows) continue;
        place(s, s->panel_row[i], MARGIN, at + 4, w - 2 * MARGIN, line);
        s->ui->label_set_text(s->panel_row[i], s->panel + s->item[item]);
        shade(s, s->panel_row[i], GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, item == s->choice ? LEVEL_PRIMARY : LEVEL_SECONDARY);
        if (item == s->choice) place(s, s->panel_focus, 8, at, w - 20, step - 1);
    }
    show(s, s->panel_focus, rows > 0);
}

/* ---- text entry ----------------------------------------------------------- */
/* Two steps with a wheel: choose a group, then a character in it. */
static const char *const GROUPS[] = {"abc", "def", "ghi", "jkl", "mno", "pqrs", "tuv", "wxyz", "0123", "4567", "89.-", "/:_@", "?!&=", "',+#"};
#define GROUP_COUNT 14U
enum { KEY_GO, KEY_SUGGEST, KEY_GROUPS = 4, KEY_SPACE = KEY_GROUPS + GROUP_COUNT, KEY_DELETE, KEY_SHIFT, KEY_DOT_COM, KEY_VOICE, KEY_CANCEL };
#define NO_GROUP 255U
_Static_assert(KEY_CANCEL < KEYS, "every key needs a label");

static bool key_exists(const browser_t *s, uint32_t key) { return key < KEY_SUGGEST || key >= KEY_GROUPS || key - KEY_SUGGEST < s->suggestions; }
static char shifted(const browser_t *s, char c) { return s->shift && c >= 'a' && c <= 'z' ? (char)(c - 32) : c; }

static void draw_entry(browser_t *s)
{
    static const char *const names[] = {"Space", "Delete", "Shift", ".com", "Speak", "Close"};
    const int32_t w = s->display.width, h = s->display.height, line = natural(s, false), step = line + 10;
    char shown[ENTRY_BYTES + 2U], face[8]; uint32_t n = 0;
    place(s, s->entry_title, MARGIN, 6, w - 2 * MARGIN, line);
    s->ui->label_set_text(s->entry_title, s->title);
    /* Show the end of a long text; a secret one only as stars. */
    for (uint32_t i = 0; i < s->entry_length; ++i) {
        if ((s->entry_flags & ENTRY_SECRET) == 0U) shown[n++] = s->entry[i];
        else if ((s->entry[i] & 0xC0) != 0x80) shown[n++] = '*';
    }
    shown[n++] = '_'; shown[n] = 0;
    const char *text = shown;
    for (;;) {
        gm_plugin_lvgl_point_t size = {0, 0};
        s->ui->text_get_size(&size, text, s->ui->font_large, 0, 0, 8000, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
        if (size.x <= w - 2 * MARGIN || text[1] == 0) break;
        do ++text; while ((*text & 0xC0) == 0x80);
    }
    const int32_t top = line + 10, big = natural(s, true);
    place(s, s->entry_text, MARGIN, top, w - 2 * MARGIN, big);
    s->ui->label_set_text(s->entry_text, text);
    int32_t y = top + big + 8;
    for (uint32_t i = 0; i < KEYS; ++i) {
        const bool inside = s->group != NO_GROUP;
        bool visible = inside ? i < 4U && GROUPS[s->group][i] != 0 : i <= KEY_CANCEL && key_exists(s, i);
        const char *name = face; int32_t x, kw, ky;
        if (visible && inside) {
            face[0] = shifted(s, GROUPS[s->group][i]); face[1] = 0;
            kw = 70; x = (w - 4 * kw) / 2 + (int32_t)i * kw; ky = y + step;
        } else if (visible && i < KEY_GROUPS) {
            name = i == KEY_GO ? "Go" : s->suggestion[i - KEY_SUGGEST];
            kw = i == KEY_GO ? 60 : (w - 2 * MARGIN - 60) / 3; x = i == KEY_GO ? MARGIN : MARGIN + 60 + (int32_t)(i - KEY_SUGGEST) * kw; ky = y;
        } else if (visible && i < KEY_SPACE) {
            const uint32_t g = i - KEY_GROUPS; uint32_t k = 0;
            for (; GROUPS[g][k] != 0; ++k) face[k] = shifted(s, GROUPS[g][k]);
            face[k] = 0; kw = (w - 2 * MARGIN) / 7; x = MARGIN + (int32_t)(g % 7U) * kw; ky = y + step * (1 + (int32_t)(g / 7U));
        } else if (visible) { name = names[i - KEY_SPACE]; kw = (w - 2 * MARGIN) / 6; x = MARGIN + (int32_t)(i - KEY_SPACE) * kw; ky = y + step * 3; }
        else { show(s, s->keys[i], false); continue; }
        show(s, s->keys[i], true);
        place(s, s->keys[i], x + 6, ky + 4, kw - 10, line);
        s->ui->label_set_text(s->keys[i], name);
        shade(s, s->keys[i], GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, i == s->key ? LEVEL_PRIMARY : LEVEL_SECONDARY);
        if (i == s->key) place(s, s->key_focus, x, ky, kw - 2, step - 2);
    }
    place(s, s->entry_hint, MARGIN, h - line - 4, w - 2 * MARGIN, line);
    s->ui->label_set_text(s->entry_hint, s->group != NO_GROUP ? "Press to type, back to return" : "Scroll to choose, press to open");
}

static void send_entry(browser_t *s, uint8_t done) /* 0 typing, 1 go, 2 cancelled, 3 speak */
{
    uint8_t m[12U + ENTRY_BYTES];
    m[8] = s->entry_id; m[9] = done; put16(m + 10, s->entry_length);
    copy_bytes(s, m + 12, s->entry, s->entry_length);
    send_up(s, m, UP_TEXT, 12U + s->entry_length);
}

static void close_entry(browser_t *s, uint8_t done)
{
    send_entry(s, done);
    s->entry_open = false; s->dirty = true;
    for (uint32_t i = 0; i < ENTRY_BYTES; ++i) s->entry[i] = 0; /* it may be a password */
    s->entry_length = 0;
}

static void type_text(browser_t *s, const char *text)
{
    for (; *text != 0 && s->entry_length + 1U < ENTRY_BYTES; ++text) s->entry[s->entry_length++] = *text;
    s->entry[s->entry_length] = 0; s->suggestions = 0; s->dirty = true;
    send_entry(s, 0);
}

static void erase(browser_t *s)
{
    while (s->entry_length > 0U && (s->entry[--s->entry_length] & 0xC0) == 0x80) {}
    s->entry[s->entry_length] = 0; s->suggestions = 0; s->dirty = true;
    send_entry(s, 0);
}

static void press_key(browser_t *s)
{
    char one[2] = {0, 0};
    if (s->group != NO_GROUP) { one[0] = shifted(s, GROUPS[s->group][s->key]); s->key = (uint8_t)(KEY_GROUPS + s->group); s->group = NO_GROUP; s->shift = false; type_text(s, one); return; }
    if (s->key == KEY_GO) close_entry(s, 1);
    else if (s->key < KEY_GROUPS) {
        const char *text = s->suggestion[s->key - KEY_SUGGEST]; uint32_t n = 0;
        for (; text[n] != 0; ++n) s->entry[n] = text[n];
        s->entry[n] = 0; s->entry_length = (uint16_t)n; close_entry(s, 1);
    }
    else if (s->key < KEY_SPACE) { s->group = (uint8_t)(s->key - KEY_GROUPS); s->key = 0; }
    else if (s->key == KEY_SPACE) type_text(s, " ");
    else if (s->key == KEY_DELETE) erase(s);
    else if (s->key == KEY_SHIFT) s->shift = !s->shift;
    else if (s->key == KEY_DOT_COM) type_text(s, ".com");
    else close_entry(s, s->key == KEY_VOICE ? 3U : 2U);
    s->dirty = true;
}

static void move_key(browser_t *s, bool forward)
{
    uint32_t count = KEY_CANCEL + 1U;
    if (s->group != NO_GROUP) { count = 0; while (GROUPS[s->group][count] != 0) ++count; }
    do s->key = (uint8_t)((s->key + (forward ? 1U : count - 1U)) % count); while (s->group == NO_GROUP && !key_exists(s, s->key));
    s->dirty = true;
}

/* ---- drawing -------------------------------------------------------------- */
static void put_message(browser_t *s, const char *headline, const char *body)
{
    const int32_t w = s->display.width, h = s->display.height, width = 460;
    gm_plugin_lvgl_point_t a = {0, 0}, b = {0, 0};
    s->ui->text_get_size(&a, headline, s->ui->font_large, 0, 4, (int16_t)width, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    s->ui->text_get_size(&b, body, s->ui->font_default, 0, 4, (int16_t)width, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    const int32_t y = (h - a.y - 14 - b.y) / 2;
    style(s, s->headline, GM_PLUGIN_LVGL_STYLE_TEXT_LINE_SPACE, 4); style(s, s->body, GM_PLUGIN_LVGL_STYLE_TEXT_LINE_SPACE, 4);
    place(s, s->headline, (w - width) / 2, y, width, a.y); place(s, s->body, (w - width) / 2, y + a.y + 14, width, b.y);
    s->ui->label_set_text(s->headline, headline); s->ui->label_set_text(s->body, body);
}

static void repaint_soon(browser_t *s) { s->repaint = true; s->repaint_until = s->host->monotonic_ms() + 300U; }

static void note(browser_t *s, const char *text, uint32_t length, bool stays)
{
    (void)copy_text(s->note_line, sizeof(s->note_line), (const uint8_t *)text, length);
    s->note_on = s->note_line[0] != 0; s->note_stays = stays; s->note_at = s->host->monotonic_ms(); s->dirty = true;
}

static void draw(browser_t *s)
{
    const uint32_t now = s->host->monotonic_ms();
    const bool silent = s->heard && s->connected && s->mode == MODE_NONE && now - s->heard_at > SILENT_MS;
    const char *headline = NULL, *body = NULL;
    if (s_call_ui.active) { s->dirty = s->repaint = true; return; }
    if (s->note_on && !s->note_stays && now - s->note_at > NOTE_MS) { s->note_on = false; s->dirty = true; }
    if (!s->connected) { headline = "Phone disconnected"; body = "Your page comes back when it reconnects"; }
    else if (!s->heard) { headline = "Source Web Browser"; body = "Start Source Web Browser in the MemoMind app"; }
    else if (silent) { headline = "The phone is not answering"; body = "Check that the MemoMind app is open"; }
    else if (s->mode == MODE_NONE && !s->panel_open && !s->entry_open) { headline = "Source Web Browser"; body = s->note_on ? s->note_line : "Loading"; }
    if (s->dirty) {
        const bool page = s->mode != MODE_NONE && headline == NULL;
        s->dirty = false;
        show(s, s->message, headline != NULL);
        if (headline != NULL) put_message(s, headline, body);
        show(s, s->entry_box, s->entry_open && headline == NULL);
        if (s->entry_open) draw_entry(s);
        show(s, s->panel_box, s->panel_open && !s->entry_open && headline == NULL);
        if (s->panel_open) draw_panel(s);
        show(s, s->screen, page && s->mode == MODE_TEXT && !s->entry_open);
        if (page && s->mode == MODE_TEXT) draw_text(s);
        if (s->panel_open && !s->note_stays) s->note_on = false; /* a passing note must not cover a menu */
        show(s, s->note, s->note_on && headline == NULL && !s->entry_open);
        if (s->note_on) {
            const int32_t line = natural(s, false), width = clamp(text_width(s, s->note_line) + 30, 60, (int32_t)s->display.width - 2 * MARGIN);
            place(s, s->note, ((int32_t)s->display.width - width) / 2, (int32_t)s->display.height - line - 16, width, line + 12);
            place(s, s->note_text, 12, 4, width - 26, line); s->ui->label_set_text(s->note_text, s->note_line);
        }
        /* LVGL shows on top of the picture page, so the picture waits until it is gone. */
        const bool covered = headline != NULL || s->entry_open || s->panel_open || s->note_on;
        if (s->covered != covered && s->mode == MODE_PICTURE) s->ui->obj_invalidate(s->ui->root_get());
        s->covered = covered; repaint_soon(s);
    }
    if (s->mode == MODE_TEXT) {
        show(s, s->pointer, s->cursor && !s->covered);
        if (s->cursor) s->ui->obj_set_pos(s->pointer, (int16_t)(s->cursor_x / 256 - 7), (int16_t)(s->cursor_y / 256 - 7));
    } else if (s->mode == MODE_PICTURE && headline == NULL && !s->entry_open && !s->panel_open) {
        /* A note only covers the last rows. */
        const int32_t bottom = s->note_on ? (int32_t)s->display.height - natural(s, false) - 18 : (int32_t)s->display.height;
        const int32_t cy = s->cursor_y / 256;
        const uint32_t start = now;
        if (s->repaint && now != s->painted_at) {
            if (draw_picture(s, 0, bottom) && (int32_t)(now - s->repaint_until) >= 0) s->repaint = false;
            s->painted_at = now;
        } else if (s->cursor && (cy != s->drawn_y || s->cursor_x / 256 != s->drawn_x)) {
            const int32_t a = cy < s->drawn_y ? cy : s->drawn_y, b = cy > s->drawn_y ? cy : s->drawn_y;
            (void)draw_picture(s, a - 8, b + 9 < bottom ? b + 9 : bottom);
        }
        s->drawn_x = s->cursor_x / 256; s->drawn_y = cy;
        s->busy_ms += s->host->monotonic_ms() - start;
    }
}

/* ---- choosing links ------------------------------------------------------- */
static bool step_pick(browser_t *s, bool forward, bool *moved)
{
    const int32_t h = s->display.height;
    *moved = false;
    if (s->mode == MODE_PICTURE) {
        const int32_t next = (int32_t)s->pick_span + (forward ? 1 : -1);
        if (next < 0 || next >= (int32_t)s->targets) return false;
        const int32_t y = (int32_t)s->target[next].y - (int32_t)s->y;
        if (forward ? y + s->target[next].h > h - 8 : y < 8) return false;
        s->pick_span = (uint16_t)next; *moved = true;
        return true;
    }
    uint32_t index = s->pick_block; int32_t span = (int32_t)s->pick_span + (forward ? 1 : -1);
    for (;;) {
        const block_t *b = block_at(s, index); int32_t y;
        if (b == NULL || !block_y(s, index, &y) || (forward ? y >= h : y + b->height <= 0)) return false;
        if (span >= 0 && span < (int32_t)b->count) {
            /* A tall paragraph may be half outside; its links count once it is mostly visible. */
            if (forward ? y + (b->height < h ? b->height : h / 2) > h + 2 : y < -(b->height < h ? 2 : h)) return false;
            s->pick_block = index; s->pick_span = (uint16_t)span; *moved = true;
            return true;
        }
        if (forward ? index + 1U >= s->total : index == 0U) return false;
        index = forward ? index + 1U : index - 1U;
        b = block_at(s, index);
        span = forward ? 0 : b != NULL ? (int32_t)b->count - 1 : 0;
        if (!forward && b != NULL && b->count == 0U) span = -1;
    }
}

/* Starts at the first choice on the screen. */
static bool start_pick(browser_t *s)
{
    const int32_t h = s->display.height;
    if (s->mode == MODE_PICTURE) {
        for (uint32_t i = 0; i < s->targets; ++i) {
            const int32_t y = (int32_t)s->target[i].y - (int32_t)s->y;
            if (y >= 0 && y < h - 10) { s->pick_span = (uint16_t)i; s->picking = true; return true; }
        }
        return false;
    }
    for (uint32_t i = s->top; i < s->total; ++i) {
        const block_t *b = block_at(s, i); int32_t y;
        if (b == NULL || !block_y(s, i, &y) || y >= h - 10) return false;
        if (b->count != 0U && y + b->height > natural(s, false)) { s->pick_block = i; s->pick_span = 0; s->picking = true; return true; }
    }
    return false;
}

static bool pick_visible(browser_t *s)
{
    int32_t y; const int32_t h = s->display.height;
    if (s->mode == MODE_PICTURE) { if (s->pick_span >= s->targets) return false; y = (int32_t)s->target[s->pick_span].y - (int32_t)s->y; return y > -(int32_t)s->target[s->pick_span].h && y < h; }
    const block_t *b = block_at(s, s->pick_block);
    return b != NULL && s->pick_span < b->count && block_y(s, s->pick_block, &y) && y < h && y + b->height > 0;
}

static void scroll_by(browser_t *s, int32_t pixels)
{
    if (s->mode == MODE_PICTURE) { const int32_t y = (int32_t)s->y + pixels; s->y = y < 0 ? 0U : (uint32_t)y; }
    else s->offset += pixels;
    settle(s);
    s->dirty = s->view_dirty = true;
}

static void send_pick(browser_t *s)
{
    if (s->mode == MODE_PICTURE) { if (s->pick_span < s->targets) send_action(s, SEND_LINK, s->target[s->pick_span].link, 0); return; }
    const block_t *b = block_at(s, s->pick_block);
    if (b != NULL && s->pick_span < b->count) send_action(s, SEND_LINK, b->spans[s->pick_span].link, 0);
}

/* The cursor chooses what lies under it, or the nearest thing within reach. */
static bool pick_at_cursor(browser_t *s)
{
    const int32_t cx = s->cursor_x / 256, cy = s->cursor_y / 256;
    if (s->mode == MODE_PICTURE) {
        int32_t best = 30 * 30;
        for (uint32_t i = 0; i < s->targets; ++i) {
            const target_t *t = &s->target[i]; const int32_t y = (int32_t)t->y - (int32_t)s->y;
            const int32_t dx = cx < t->x ? t->x - cx : cx > t->x + t->w ? cx - t->x - t->w : 0, dy = cy < y ? y - cy : cy > y + t->h ? cy - y - t->h : 0;
            if (dx * dx + dy * dy < best) { best = dx * dx + dy * dy; s->pick_span = (uint16_t)i; }
        }
        return best < 30 * 30;
    }
    int32_t y = -s->offset;
    for (uint32_t i = s->top; i < s->total && y <= cy; ++i) {
        const block_t *b = block_at(s, i);
        if (b == NULL) return false;
        if (cy < y + b->height) {
            if (b->count == 0U) return false;
            /* Find the character near the cursor by laying out the lines again. */
            const bool large = large_block(s, b->kind); const char *text = b->text;
            int32_t line = (cy - y - gap_before(b->kind)) / (natural(s, large) + line_space(s, large)); uint32_t characters = 0;
            while (line-- > 0 && *text != 0) {
                const uint32_t n = s->ui->text_get_next_line(text, font_of(s, large), 0, (int16_t)block_w(s, b->kind), NULL, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
                for (uint32_t k = 0; k < n; ++k) if ((text[k] & 0xC0) != 0x80) ++characters;
                if (n == 0U) break;
                text += n;
            }
            characters += (uint32_t)clamp((cx - block_x(b->kind)) / (natural(s, large) * 2 / 5 + 1), 0, 200);
            uint32_t best = UINT32_MAX;
            for (uint32_t k = 0; k < b->count; ++k) {
                const uint32_t away = characters < b->spans[k].from ? b->spans[k].from - characters : characters > b->spans[k].to ? characters - b->spans[k].to : 0U;
                if (away < best) { best = away; s->pick_span = (uint16_t)k; }
            }
            s->pick_block = i;
            return best < 12U || b->kind == KIND_ROW || b->kind == KIND_PICTURE;
        }
        y += b->height;
    }
    return false;
}

static void set_cursor(browser_t *s, bool on)
{
    if (on && (s->host->imu_enable == NULL || s->host->imu_read == NULL)) { note(s, "Head motion is not available", 28, false); return; }
    s->cursor = on;
    if (s->host->imu_enable != NULL)
        (void)s->host->imu_enable((uint8_t)((on ? GM_PLUGIN_IMU_ENABLE_RAW : 0U) | ((s->settings & SET_GESTURES) != 0U ? GM_PLUGIN_IMU_ENABLE_GESTURES : 0U)));
    s->cursor_x = (int32_t)s->display.width * 128; s->cursor_y = (int32_t)s->display.height * 128;
    s->imu_at = s->host->monotonic_ms(); s->dirty = true;
}

/* Turning the head moves the cursor by the measured turning rate. A slow average of small
 * rates is taken as sensor drift. Which axis is which must be confirmed on real glasses. */
static void move_cursor(browser_t *s, uint32_t now)
{
    gm_plugin_imu_sample_t m;
    const int32_t elapsed = clamp((int32_t)(now - s->imu_at), 0, 50);
    if (!s->cursor || elapsed == 0 || s->host->imu_read(&m) != GM_PLUGIN_OK) return;
    s->imu_at = now;
    int32_t turn = m.gyro_raw[2], tilt = ((int32_t)m.gyro_raw[0] - m.gyro_raw[1]) / 2;
    if ((s->settings & SET_SWAP_X) != 0U) turn = -turn;
    if ((s->settings & SET_SWAP_Y) != 0U) tilt = -tilt;
    if (turn - s->drift_x / 64 < 160 && turn - s->drift_x / 64 > -160) s->drift_x += turn - s->drift_x / 64;
    if (tilt - s->drift_y / 64 < 160 && tilt - s->drift_y / 64 > -160) s->drift_y += tilt - s->drift_y / 64;
    turn -= s->drift_x / 64; tilt -= s->drift_y / 64;
    if (turn < 60 && turn > -60) turn = 0; /* a still head keeps a still cursor */
    if (tilt < 60 && tilt > -60) tilt = 0;
    const int32_t h = s->display.height;
    s->cursor_x = clamp(s->cursor_x + turn * elapsed / 64 * s->speed / 8, 0, ((int32_t)s->display.width - 1) * 256);
    s->cursor_y = clamp(s->cursor_y + tilt * elapsed / 64 * s->speed / 8, 0, (h - 1) * 256);
    /* Holding the cursor at an edge scrolls. */
    if (!s->covered && now - s->scroll_at > 120U) {
        if (s->cursor_y / 256 > h - 6) { s->scroll_at = now; scroll_by(s, 24); }
        else if (s->cursor_y / 256 < 6 && (s->top != 0U || s->offset != 0 || s->y != 0U)) { s->scroll_at = now; scroll_by(s, -24); }
    }
}

/* ---- controls ------------------------------------------------------------- */
static void leave(browser_t *s) { send_action(s, ACT_EXIT, 0, 0); s->exiting = true; s->host->app_exit(); }

static void act(browser_t *s, uint8_t action)
{
    const uint32_t now = s->host->monotonic_ms();
    const bool wheel = action == ACT_SCROLL_DOWN || action == ACT_SCROLL_UP, forward = action == ACT_SCROLL_DOWN || action == ACT_PAGE_DOWN;
    const int32_t line = natural(s, (s->settings & SET_LARGE) != 0U) + 2, page = (int32_t)s->display.height - 2 * line;
    if (s->exiting || action == ACT_NONE || action >= ACT_COUNT || s_call_ui.active) return;
    if (action == ACT_EXIT) { leave(s); return; }
    if (wheel) { if (now - s->scroll_at < (s->entry_open || s->panel_open || s->picking ? KEY_STEP_MS : WHEEL_MS)) return; s->scroll_at = now; }
    if (s->entry_open) {
        if (wheel || action == ACT_PAGE_DOWN || action == ACT_PAGE_UP) move_key(s, forward);
        else if (action == ACT_PRESS) press_key(s);
        else if (action == ACT_BACK || action == ACT_MENU) { if (s->group != NO_GROUP) { s->key = (uint8_t)(KEY_GROUPS + s->group); s->group = NO_GROUP; s->dirty = true; } else close_entry(s, 2); }
        return;
    }
    if (s->panel_open) {
        if ((wheel || action == ACT_PAGE_DOWN || action == ACT_PAGE_UP) && s->items != 0U) { s->choice = (uint8_t)((s->choice + (forward ? 1U : s->items - 1U)) % s->items); s->dirty = true; }
        else if (action == ACT_PRESS && s->items != 0U) send_action(s, SEND_ITEM, s->choice, s->panel_id);
        else if (action == ACT_BACK || action == ACT_MENU) { s->panel_open = false; s->dirty = true; send_action(s, SEND_CLOSE, 0, s->panel_id); }
        return;
    }
    switch (action) {
    case ACT_SCROLL_DOWN: case ACT_SCROLL_UP: {
        bool moved = false;
        if (s->mode == MODE_NONE) return;
        if (s->picking && !s->cursor) {
            if (!pick_visible(s)) { s->picking = false; if (start_pick(s)) { s->dirty = true; return; } s->picking = true; }
            else if (step_pick(s, forward, &moved)) { s->dirty = true; return; }
            scroll_by(s, (forward ? 3 : -3) * line);
            if (!pick_visible(s)) (void)start_pick(s); else (void)step_pick(s, forward, &moved);
            return;
        }
        scroll_by(s, (forward ? 1 : -1) * (int32_t)s->scroll_step * line);
        return;
    }
    case ACT_PAGE_DOWN: case ACT_PAGE_UP: scroll_by(s, forward ? page : -page); return;
    case ACT_PRESS:
        if (s->cursor) { if (pick_at_cursor(s)) { s->picking = s->dirty = true; send_pick(s); } else note(s, "Nothing to open here", 20, false); return; }
        if (s->picking && pick_visible(s)) { send_pick(s); return; }
        if (!start_pick(s)) note(s, "No links on this screen", 23, false);
        s->dirty = true;
        return;
    case ACT_BACK:
        if (s->picking && (s->page_flags & PAGE_PICK) == 0U) { s->picking = false; s->dirty = true; return; }
        break;
    case ACT_CURSOR: set_cursor(s, !s->cursor); return;
    case ACT_CENTER: if (s->cursor) { s->cursor_x = (int32_t)s->display.width * 128; s->cursor_y = (int32_t)s->display.height * 128; s->drift_x = s->drift_y = 0; } return;
    default: break;
    }
    send_action(s, action, 0, 0);
}

static void use(browser_t *s, uint8_t input) { act(s, s->map[input]); }

static void log_input(browser_t *s, uint8_t source, uint32_t key, uint32_t phase, uint32_t device, int32_t value, uint32_t usage)
{
    uint8_t m[20] = {0};
    m[8] = source; m[9] = (uint8_t)key; m[10] = (uint8_t)phase; m[11] = (uint8_t)device; put32(m + 12, (uint32_t)value); put16(m + 16, usage);
    send_up(s, m, UP_INPUT, sizeof(m));
}

/* A Bluetooth keyboard: standard HID usage numbers, US layout. */
static bool keyboard(browser_t *s, const gm_plugin_input_event_t *e)
{
    static const char plain[] = "1234567890\0\0\0\0 -=[]\\\0;'`,./", upper[] = "!@#$%^&*()\0\0\0\0 _+{}|\0:\"~<>?";
    const bool shift = (e->modifiers & 0x22U) != 0U, control = (e->modifiers & 0x99U) != 0U;
    const uint16_t u = e->usage_id;
    char text[2] = {0, 0};
    if (e->usage_page != 7U || (e->phase != GM_PLUGIN_INPUT_PHASE_DOWN && e->phase != GM_PLUGIN_INPUT_PHASE_REPEAT)) return false;
    if (u >= 4U && u <= 29U) text[0] = (char)((shift ? 'A' : 'a') + u - 4U);
    else if (u >= 30U && u <= 56U) text[0] = shift ? upper[u - 30U] : plain[u - 30U];
    if (s->entry_open) {
        if (u == 40U) close_entry(s, 1); else if (u == 41U) close_entry(s, 2); else if (u == 42U) erase(s);
        else if (text[0] != 0 && !control) { s->group = NO_GROUP; type_text(s, text); } else return false;
        return true;
    }
    if (u == 40U) act(s, ACT_PRESS); else if (u == 41U || u == 42U) act(s, ACT_BACK); else if (u == 44U) act(s, shift ? ACT_PAGE_UP : ACT_PAGE_DOWN);
    else if (u == 43U) { if (!s->picking) act(s, ACT_PRESS); else act(s, shift ? ACT_SCROLL_UP : ACT_SCROLL_DOWN); }
    else if (text[0] == 'l' || text[0] == '/') act(s, ACT_ADDRESS); else if (text[0] == 't') act(s, ACT_TABS); else if (text[0] == 'r') act(s, ACT_RELOAD);
    else if (text[0] == 'm') act(s, ACT_MENU); else if (text[0] == 'v') act(s, ACT_MODE);
    else return false;
    return true;
}

static void on_input(void *context, const gm_plugin_input_event_t *e)
{
    browser_t *s = context;
    int32_t input = -1;
    if (e == NULL || e->struct_size < sizeof(*e) || !s->running) return;
    if (gm_plugin_input_event_class(e) == GM_PLUGIN_INPUT_CLASS_REL) {
        if (e->axis != GM_PLUGIN_INPUT_AXIS_WHEEL || e->value == 0) return;
        input = e->value < 0 ? INPUT_WHEEL_DOWN : INPUT_WHEEL_UP;
    } else {
        if (keyboard(s, e)) return; /* never log what is typed */
        if (e->phase != GM_PLUGIN_INPUT_PHASE_DOWN) return;
        switch (e->key) {
        case GM_PLUGIN_INPUT_KEY_DOWN: case GM_PLUGIN_INPUT_KEY_SCROLL_DOWN: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_UP: input = INPUT_WHEEL_DOWN; break;
        case GM_PLUGIN_INPUT_KEY_UP: case GM_PLUGIN_INPUT_KEY_SCROLL_UP: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_DOWN: input = INPUT_WHEEL_UP; break;
        case GM_PLUGIN_INPUT_KEY_RIGHT: case GM_PLUGIN_INPUT_KEY_PAGE_DOWN: case GM_PLUGIN_INPUT_KEY_NEXT: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_LEFT: input = INPUT_NEXT; break;
        case GM_PLUGIN_INPUT_KEY_LEFT: case GM_PLUGIN_INPUT_KEY_PAGE_UP: case GM_PLUGIN_INPUT_KEY_PREV: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_RIGHT: input = INPUT_PREVIOUS; break;
        case GM_PLUGIN_INPUT_KEY_SELECT: case GM_PLUGIN_INPUT_KEY_PLAY_PAUSE: case GM_PLUGIN_INPUT_KEY_MOUSE_LEFT: case GM_PLUGIN_INPUT_KEY_TOUCH_TAP: case GM_PLUGIN_INPUT_KEY_GAMEPAD_A: input = INPUT_PRESS; break;
        case GM_PLUGIN_INPUT_KEY_DOUBLE: case GM_PLUGIN_INPUT_KEY_TOUCH_DOUBLE_TAP: input = INPUT_DOUBLE; break;
        case GM_PLUGIN_INPUT_KEY_BACK: case GM_PLUGIN_INPUT_KEY_MOUSE_RIGHT: case GM_PLUGIN_INPUT_KEY_GAMEPAD_B: input = INPUT_BACK; break;
        case GM_PLUGIN_INPUT_KEY_MENU: case GM_PLUGIN_INPUT_KEY_LONG: case GM_PLUGIN_INPUT_KEY_TOUCH_LONG_PRESS: input = INPUT_MENU; break;
        case GM_PLUGIN_INPUT_KEY_HOME: input = INPUT_LONG; break;
        case GM_PLUGIN_INPUT_KEY_TOUCH_DOWN: case GM_PLUGIN_INPUT_KEY_TOUCH_UP: case GM_PLUGIN_INPUT_KEY_TOUCH_MOVE: return;
        default: break;
        }
        if (e->usage_page != 7U) log_input(s, 1U, e->key, e->phase, e->source, e->value, e->usage_id);
    }
    if (input >= 0) use(s, (uint8_t)input);
}

static bool on_button(browser_t *s, uint16_t button, uint16_t action)
{
    if (button == GM_PLUGIN_BUTTON_PRIMARY) {
        if (action == GM_PLUGIN_BUTTON_ACTION_SINGLE) use(s, INPUT_PRESS);
        else if (action == GM_PLUGIN_BUTTON_ACTION_DOUBLE) use(s, INPUT_DOUBLE);
        else if (action == GM_PLUGIN_BUTTON_ACTION_TRIPLE) use(s, INPUT_TRIPLE);
        else if (action == GM_PLUGIN_BUTTON_ACTION_LONG || action == GM_PLUGIN_BUTTON_ACTION_VERY_LONG) use(s, INPUT_LONG);
        else return false;
        return true;
    }
    if (action != GM_PLUGIN_BUTTON_ACTION_TRIGGER) return false;
    log_input(s, 0U, button, action, 0U, 0, 0U);
    switch (button) {
    case GM_PLUGIN_BUTTON_DOWN: case GM_PLUGIN_BUTTON_SCROLL_DOWN: use(s, INPUT_WHEEL_DOWN); return true;
    case GM_PLUGIN_BUTTON_UP: case GM_PLUGIN_BUTTON_SCROLL_UP: use(s, INPUT_WHEEL_UP); return true;
    case GM_PLUGIN_BUTTON_RIGHT: case GM_PLUGIN_BUTTON_PAGE_DOWN: use(s, INPUT_NEXT); return true;
    case GM_PLUGIN_BUTTON_LEFT: case GM_PLUGIN_BUTTON_PAGE_UP: use(s, INPUT_PREVIOUS); return true;
    case GM_PLUGIN_BUTTON_BACK: use(s, INPUT_BACK); return true;
    case GM_PLUGIN_BUTTON_HOME: use(s, INPUT_LONG); return true;
    default: return false;
    }
}

static void apply_settings(browser_t *s, uint8_t settings)
{
    if (s->input != NULL) {
        const bool want = (settings & SET_RAW_INPUT) != 0U;
        if (want && !s->raw_active) s->raw_active = s->input->subscribe(GM_PLUGIN_INPUT_CLASS_KEY | GM_PLUGIN_INPUT_CLASS_REL | GM_PLUGIN_INPUT_CLASS_TOUCH, on_input, s) == GM_PLUGIN_OK;
        else if (!want && s->raw_active) { s->input->unsubscribe(); s->raw_active = false; }
    }
    const uint8_t changed = settings ^ s->settings;
    s->settings = settings;
    if ((changed & (SET_LARGE | SET_AIRY)) != 0U) for (uint32_t i = 0; i < SLOTS; ++i) if (s->block[i].text != NULL) measure(s, &s->block[i]);
    if (changed != 0U) { set_cursor(s, (settings & SET_CURSOR) != 0U); if (s->mode != MODE_NONE) settle(s); }
    s->dirty = true;
}

/* ---- messages ------------------------------------------------------------- */
static void send_info(browser_t *s)
{
    uint8_t m[20] = {0};
    put16(m + 8, s->display.width); put16(m + 10, s->display.height);
    m[12] = (uint8_t)((s->input != NULL ? 1U : 0U) | (s->host->imu_read != NULL ? 2U : 0U));
    m[13] = s->host->battery_percent != NULL ? s->host->battery_percent() : 255U;
    put16(m + 14, SLOTS); m[16] = PICTURES; m[17] = s->strips;
    send_up(s, m, UP_INFO, sizeof(m));
}

static void send_view(browser_t *s, uint32_t now)
{
    uint8_t m[36];
    m[8] = s->mode; m[9] = (uint8_t)((s->picking ? 1U : 0U) | (s->panel_open ? 2U : 0U) | (s->entry_open ? 4U : 0U) | (s->cursor ? 8U : 0U));
    put32(m + 10, s->mode == MODE_PICTURE ? s->y : s->top); put32(m + 14, (uint32_t)s->offset);
    put32(m + 18, s->bytes); put32(m + 22, s->damaged); put32(m + 26, now); put32(m + 30, s->busy_ms);
    m[34] = s->host->battery_percent != NULL ? s->host->battery_percent() : 255U; m[35] = s->strips;
    send_up(s, m, UP_VIEW, sizeof(m));
    s->view_at = now; s->view_dirty = false;
}

/* mode, flags, total32, start32, offset32, title */
static void open_page(browser_t *s, const uint8_t *m, uint32_t length)
{
    if (length < 22U || m[8] > MODE_PICTURE) return;
    /* Whatever a picture page painted directly must not stay behind another kind of page. */
    if (s->mode == MODE_PICTURE && m[8] != MODE_PICTURE) s->ui->obj_invalidate(s->ui->root_get());
    free_page(s);
    s->epoch = get16(m + 2); s->mode = m[8]; s->page_flags = m[9]; s->total = get32(m + 10);
    s->top = s->y = get32(m + 14); s->offset = (int32_t)get32(m + 18);
    s->picking = false; s->pick_block = s->pick_span = 0; s->panel_open = false;
    if (s->mode == MODE_PICTURE) {
        for (s->strips = 0; s->strips < STRIPS; ++s->strips)
            if ((s->strip[s->strips] = s->host->alloc(s->display.width / 2U * STRIP_ROWS)) == NULL) break;
        if (s->strips < STRIP_MIN) { /* the phone sees 0 strips and uses text instead */
            free_page(s); s->mode = MODE_NONE; s->host->log("browser: no memory for pictures");
        }
        settle(s);
    }
    if (length > 22U) note(s, (const char *)m + 22, length - 22U, false);
    s->dirty = true;
    send_view(s, s->host->monotonic_ms());
}

/* index32, kind, spans, picture w16 h16, text length16, spans[from16 to16 link16], text */
static void receive_block(browser_t *s, const uint8_t *m, uint32_t length)
{
    if (length < 20U || s->mode != MODE_TEXT) return;
    const uint32_t index = get32(m + 8), count = m[13], size = get16(m + 18), text = 20U + count * 6U;
    if (index >= s->total || m[12] >= KIND_COUNT || count > SPANS || size > TEXT_MAX || length < text + size) { s->damaged++; return; }
    block_t *b = &s->block[index % SLOTS];
    s->host->free(b->text); b->text = NULL;
    const uint32_t room = (size + 4U) & ~3U;
    char *memory = s->host->alloc(room + count * sizeof(span_t));
    if (memory == NULL) { s->damaged++; s->host->log("browser: no memory for text"); return; }
    b->text = memory; b->spans = (span_t *)(void *)(memory + room); b->index = index; b->kind = m[12]; b->count = (uint8_t)count;
    b->picture_w = get16(m + 14); b->picture_h = get16(m + 16);
    (void)copy_text(b->text, room, m + text, size);
    for (uint32_t i = 0; i < count; ++i) { const uint8_t *p = m + 20U + i * 6U; b->spans[i] = (span_t){get16(p), get16(p + 2), get16(p + 4)}; }
    measure(s, b);
    s->dirty = true;
    settle(s);
    if ((s->page_flags & PAGE_PICK) != 0U && !s->picking && !s->cursor) (void)start_pick(s);
}

/* index32, w16, h16, data: 16 gray levels as an indexed image */
static void receive_picture(browser_t *s, const uint8_t *m, uint32_t length)
{
    if (length < 20U || s->mode != MODE_TEXT || s->ui->struct_size < GM_PLUGIN_LVGL_API_1_1_SIZE) return;
    const uint32_t index = get32(m + 8), w = get16(m + 12), h = get16(m + 14), size = 64U + (w + 1U) / 2U * h;
    if (w == 0U || h == 0U || w > 400U || size > PICTURE_BYTES) { s->damaged++; return; }
    picture_t *p = picture_of(s, index);
    if (p == NULL) { /* replace the one farther away */
        p = &s->picture[0];
        for (uint32_t i = 0; i < PICTURES; ++i) {
            picture_t *q = &s->picture[i];
            if (q->data == NULL) { p = q; break; }
            if ((q->index > s->top ? q->index - s->top : s->top - q->index) > (p->index > s->top ? p->index - s->top : s->top - p->index)) p = q;
        }
    }
    const uint32_t slot = (uint32_t)(p - s->picture);
    if (s->image[slot] != NULL) { s->ui->obj_delete(s->image[slot]); s->image[slot] = NULL; }
    s->host->free(p->data);
    if ((p->data = s->host->alloc(size)) == NULL) { s->host->log("browser: no memory for an image"); return; }
    for (uint32_t i = 0; i < 16U; ++i) { p->data[i * 4U] = p->data[i * 4U + 1U] = p->data[i * 4U + 2U] = (uint8_t)(i * 17U); p->data[i * 4U + 3U] = 255U; }
    if (!strip_decode(s->coder, m + 16, length - 16U, p->data + 64, w, h)) { s->damaged++; s->host->free(p->data); p->data = NULL; return; }
    p->index = index; p->w = (uint16_t)w; p->h = (uint16_t)h; s->dirty = true;
}

static void receive_strip(browser_t *s, const uint8_t *m, uint32_t length)
{
    if (length < 16U || s->mode != MODE_PICTURE || s->strips == 0U) return;
    const uint32_t index = get32(m + 8), slot = index % s->strips;
    if (index * STRIP_ROWS >= s->total) return;
    s->strip_index[slot] = UINT32_MAX;
    if (!strip_decode(s->coder, m + 12, length - 12U, s->strip[slot], s->display.width, STRIP_ROWS)) { s->damaged++; return; }
    s->strip_index[slot] = index;
    if (index * STRIP_ROWS < s->y + s->display.height && (index + 1U) * STRIP_ROWS > s->y) repaint_soon(s);
}

/* id, items, chosen, title and items as length-prefixed text */
static void open_panel(browser_t *s, const uint8_t *m, uint32_t length)
{
    if (length < 12U || m[9] > ITEMS) return;
    uint32_t at = 11, used = 0;
    for (uint32_t i = 0; i <= m[9]; ++i) {
        if (at >= length || at + 1U + m[at] > length || used + m[at] + 1U > PANEL_BYTES) return;
        if (i != 0U) s->item[i - 1U] = (uint16_t)used;
        used += copy_text(s->panel + used, m[at] + 1U, m + at + 1U, m[at]) + 1U;
        at += 1U + m[at];
    }
    s->panel_id = m[8]; s->items = m[9]; s->choice = m[10] < s->items ? m[10] : 0U; s->first_row = 0;
    s->panel_open = true; s->entry_open = false; s->dirty = true;
}

static void on_message(browser_t *s, const uint8_t *m, uint32_t length)
{
    uint8_t up[12];
    if (m == NULL || length < HEADER || m[0] != PROTOCOL) return;
    s->bytes += length; s->heard_at = s->host->monotonic_ms();
    if (!s->heard) { s->heard = true; s->dirty = true; }
    /* Page content of an earlier page arrives late after a fast click: ignore it. */
    if ((m[1] == DOWN_BLOCK || m[1] == DOWN_STRIP || m[1] == DOWN_TARGETS || m[1] == DOWN_PICTURE || m[1] == DOWN_GO) && get16(m + 2) != s->epoch) return;
    switch (m[1]) {
    case DOWN_HELLO: s->connected = true; s->dirty = true; send_info(s); break;
    case DOWN_PAGE: open_page(s, m, length); break;
    case DOWN_BLOCK: receive_block(s, m, length); break;
    case DOWN_STRIP: receive_strip(s, m, length); break;
    case DOWN_PICTURE: receive_picture(s, m, length); break;
    case DOWN_TARGETS: { /* first16, count16, [link16 x16 w16 h16 y32] in reading order */
        if (length < 12U) return;
        const uint32_t first = get16(m + 8), count = get16(m + 10);
        const uint32_t link = s->pick_span < s->targets ? s->target[s->pick_span].link : UINT32_MAX;
        if (first == 0U) s->targets = 0; /* a new set for another part of the page */
        if (first != s->targets || first + count > TARGETS || length < 12U + count * 12U) return;
        for (uint32_t i = 0; i < count; ++i) {
            const uint8_t *p = m + 12U + i * 12U;
            s->target[first + i] = (target_t){.link = get16(p), .x = get16(p + 2), .w = get16(p + 4), .h = get16(p + 6), .y = get32(p + 8)};
            if (s->target[first + i].link == link) s->pick_span = (uint16_t)(first + i);
        }
        s->targets = (uint16_t)(first + count);
        break;
    }
    case DOWN_STATUS: if (length >= 9U) note(s, (const char *)m + 9, length - 9U, m[8] != 0U); break; /* stays, text */
    case DOWN_PANEL:
        if (length == HEADER) { s->panel_open = false; s->dirty = true; } else open_panel(s, m, length);
        break;
    case DOWN_ENTRY: /* id, flags, title length, title, text */
        if (length == HEADER) { s->entry_open = false; s->dirty = true; break; }
        if (length < 11U || length < 11U + (uint32_t)m[10]) return;
        s->entry_id = m[8]; s->entry_flags = m[9]; s->entry_open = true; s->panel_open = false; s->group = NO_GROUP; s->shift = false; s->suggestions = 0; s->key = KEY_GROUPS;
        (void)copy_text(s->title, sizeof(s->title), m + 11, m[10]);
        s->entry_length = (uint16_t)copy_text(s->entry, sizeof(s->entry), m + 11 + m[10], length - 11U - m[10]);
        s->dirty = true;
        break;
    case DOWN_SUGGEST: { /* entry id, count, length-prefixed text */
        uint32_t at = 10; const bool on_suggestion = s->key >= KEY_SUGGEST && s->key < KEY_GROUPS;
        if (length < 10U || !s->entry_open || m[8] != s->entry_id || m[9] > 3U) return;
        s->suggestions = 0;
        while (s->suggestions < m[9] && at < length && at + 1U + m[at] <= length) { (void)copy_text(s->suggestion[s->suggestions++], 64U, m + at + 1U, m[at]); at += 1U + m[at]; }
        if (on_suggestion && s->group == NO_GROUP) s->key = KEY_GO;
        s->dirty = true;
        break;
    }
    case DOWN_GO: /* block or row32, offset32 */
        if (length < 16U) return;
        s->top = s->y = get32(m + 8); s->offset = (int32_t)get32(m + 12); settle(s); s->picking = false;
        if ((s->page_flags & PAGE_PICK) != 0U && !s->cursor) (void)start_pick(s);
        s->dirty = s->view_dirty = true;
        break;
    case DOWN_SETTINGS: /* flags, scroll lines, cursor speed, action per input */
        if (length < 11U + INPUT_COUNT) return;
        s->scroll_step = (uint8_t)clamp(m[9], 1, 9); s->speed = (uint8_t)clamp(m[10], 1, 32);
        for (uint32_t i = 0; i < INPUT_COUNT; ++i) s->map[i] = m[11U + i] < ACT_COUNT ? m[11U + i] : ACT_NONE;
        /* There must always be a way out. */
        { bool out = false; for (uint32_t i = 0; i < INPUT_COUNT; ++i) out = out || s->map[i] == ACT_EXIT; if (!out) s->map[INPUT_LONG] = ACT_EXIT; }
        apply_settings(s, m[8]);
        break;
    case DOWN_PING: put32(up + 8, s->heard_at); send_up(s, up, UP_PONG, sizeof(up)); break;
    default: break;
    }
}

/* ---- host callbacks ------------------------------------------------------- */
static bool on_event(void *context, const gm_plugin_event_t *e)
{
    browser_t *s = context;
    if (e == NULL) return false;
    if (e->type == GM_PLUGIN_EVENT_BT_MESSAGE) {
        if (e->data.bt.channel != CHANNEL_DOWN) return false;
        on_message(s, e->data.bt.data, e->data.bt.length);
        return true;
    }
    if (e->type == GM_PLUGIN_EVENT_BUTTON) return on_button(s, e->data.button.button, e->data.button.action);
    if (e->type == GM_PLUGIN_EVENT_CONNECTION) {
        s->connected = e->data.connection.connected; s->dirty = true; s->heard_at = s->host->monotonic_ms();
        if (s->connected) send_info(s);
        return true;
    }
    if (e->type == GM_PLUGIN_EVENT_IMU_GESTURE && (s->settings & SET_GESTURES) != 0U && e->data.imu_gesture.active) {
        switch (e->data.imu_gesture.gesture) {
        case GM_PLUGIN_IMU_GESTURE_LEFT: use(s, INPUT_HEAD_LEFT); return true;
        case GM_PLUGIN_IMU_GESTURE_RIGHT: use(s, INPUT_HEAD_RIGHT); return true;
        case GM_PLUGIN_IMU_GESTURE_NOD: use(s, INPUT_NOD); return true;
        default: return false;
        }
    }
    return false;
}

static void on_loop(void *context, uint32_t elapsed_ms)
{
    browser_t *s = context;
    (void)elapsed_ms;
    if (!s->running || s->exiting) return;
    const uint32_t now = s->host->monotonic_ms();
    if (s_call_ui.redraw_pending) { s_call_ui.redraw_pending = false; s->dirty = true; }
    if (s->heard && s->mode == MODE_NONE && now - s->heard_at > SILENT_MS && now - s->heard_at < SILENT_MS + 100U) s->dirty = true;
    move_cursor(s, now);
    draw(s);
    if (s->connected && s->mode != MODE_NONE && ((s->view_dirty && now - s->view_at >= VIEW_MS) || now - s->view_at >= 2000U)) send_view(s, now);
}

static void on_stop(void *context)
{
    browser_t *s = context;
    if (!s->running && s->coder == NULL) return;
    if (!s->exiting) send_action(s, ACT_EXIT, 0, 0);
    if (s->input != NULL && s->raw_active) s->input->unsubscribe();
    s->raw_active = false;
    if (s->host->imu_enable != NULL) (void)s->host->imu_enable(GM_PLUGIN_IMU_ENABLE_NONE);
    s->running = false;
    example_call_ui_stop(&s_call_ui);
    free_page(s);
    obj_t *root = s->ui->root_get();
    if (root != NULL) s->ui->obj_clean(root);
    s->host->free(s->coder); s->coder = NULL;
    s->host->free(s->panel); s->panel = NULL;
}

static gm_plugin_result_t on_start(void *context)
{
    static const uint8_t defaults[INPUT_COUNT] = {ACT_SCROLL_DOWN, ACT_SCROLL_UP, ACT_PRESS, ACT_MENU, ACT_BACK, ACT_EXIT, ACT_BACK, ACT_MENU, ACT_PAGE_DOWN, ACT_PAGE_UP, ACT_NONE, ACT_NONE, ACT_NONE};
    browser_t *s = context;
    gm_plugin_result_t result;
    if (s->host->display_get_info(&s->display) != GM_PLUGIN_OK || s->display.pixel_format != GM_PLUGIN_PIXEL_GRAY_4 ||
        s->display.width < 400U || s->display.width > STRIP_MAX_WIDTH || s->display.height < 200U || s->display.height > 350U) return GM_PLUGIN_ENOTSUP;
    if ((result = example_call_ui_start(&s_call_ui)) != GM_PLUGIN_OK) return result;
    s->running = s->connected = true; s->exiting = s->heard = s->raw_active = s->covered = false;
    s->mode = MODE_NONE; s->epoch = 0; s->total = s->top = s->y = 0; s->offset = 0; s->settings = 0; s->scroll_step = 3; s->speed = 8;
    s->picking = s->cursor = s->panel_open = s->entry_open = s->note_on = s->view_dirty = s->repaint = false; s->items = 0; s->targets = 0; s->strips = 0;
    s->drift_x = s->drift_y = 0; s->bytes = s->damaged = s->busy_ms = 0;
    for (uint32_t i = 0; i < INPUT_COUNT; ++i) s->map[i] = defaults[i];
    s->scroll_at = s->heard_at = s->view_at = s->host->monotonic_ms(); s->scroll_at -= 1000U;
    s->coder = s->host->alloc(sizeof(strip_t)); s->panel = s->host->alloc(PANEL_BYTES);
    if (s->coder == NULL || s->panel == NULL || !build_ui(s)) { s->exiting = true; on_stop(s); return GM_PLUGIN_ENOMEM; }
    send_info(s);
    return GM_PLUGIN_OK;
}

static void on_suspend(void *context) { browser_t *s = context; send_action(s, SEND_SUSPEND, 0, 0); s->running = false; }

static void on_resume(void *context)
{
    browser_t *s = context;
    const uint8_t settings = s->settings;
    s->running = true; s->raw_active = false; s->dirty = true; s->heard_at = s->host->monotonic_ms();
    apply_settings(s, settings); set_cursor(s, s->cursor);
    send_action(s, SEND_RESUME, 0, 0);
}

gm_plugin_result_t gm_plugin_entry(const gm_plugin_host_api_t *host, gm_plugin_descriptor_t *plugin)
{
    const gm_plugin_capabilities_t required = GM_PLUGIN_CAP_BLUETOOTH | GM_PLUGIN_CAP_DISPLAY_BITMAP | GM_PLUGIN_CAP_BUTTON;
    if (host == NULL || plugin == NULL || host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE || plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->abi_version, GM_PLUGIN_ABI_MIN_VERSION) || (host->capabilities & required) != required ||
        host->log == NULL || host->monotonic_ms == NULL || host->alloc == NULL || host->free == NULL || host->display_get_info == NULL || host->bt_send == NULL ||
        host->app_exit == NULL || host->graphics.lvgl == NULL || host->graphics.framebuffer.lock == NULL || host->graphics.framebuffer.unlock == NULL || host->extension_get == NULL) return GM_PLUGIN_ENOTSUP;
    if (host->graphics.lvgl->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE || !GM_PLUGIN_VERSION_COMPATIBLE(host->graphics.lvgl->api_version, GM_PLUGIN_LVGL_API_MIN_VERSION)) return GM_PLUGIN_EVERSION;
    browser.host = host; browser.ui = host->graphics.lvgl; s_call_ui.host = host;
    (void)gm_plugin_libc_get(host, &browser.libc);
    (void)gm_plugin_input_get(host, &browser.input);
    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION; plugin->context = &browser;
    plugin->on_start = on_start; plugin->on_stop = on_stop; plugin->on_suspend = on_suspend; plugin->on_resume = on_resume;
    plugin->on_loop = on_loop; plugin->on_event = on_event;
    return GM_PLUGIN_OK;
}
