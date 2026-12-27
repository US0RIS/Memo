/* The smallest app that uses every glasses module of the Core Library: a menu for the ring, a
 * page of compressed strips, video, and numbers for the diagnostics page of the phone. */
#include "../common/call_ui.h"
#include "gm_plugin.h"
#include "gm_plugin_input.h"
#include "gm_plugin_lvgl_api.h"
#include "core/mc_bytes.h"
#include "core/mc_draw.h"
#include "core/mc_input.h"
#include "core/mc_picture.h"
#include "core/mc_stats.h"
#include "core/mc_strip.h"
#include "core/mc_ui.h"
#define CHANNEL_DOWN 0x4D43U
#define CHANNEL_UP 0x4D44U
#define ROWS 4U
#define STRIP_ROWS 32U
#define STRIPS 11U
enum { DOWN_HELLO = 1, DOWN_STRIP, DOWN_FRAME, DOWN_PING, DOWN_SINK, DOWN_REPORT, DOWN_MENU };
enum { UP_INFO = 1, UP_INPUT, UP_CHOICE, UP_PONG, UP_SINK, UP_REPORT, UP_REFUSED };
enum { VIEW_MENU, VIEW_PAGE, VIEW_VIDEO };

typedef struct {
    const gm_plugin_host_api_t *host;
    mc_ui_t *ui;
    const gm_plugin_input_extension_api_t *input;
    gm_plugin_display_info_t display;
    mc_obj_t *menu, *focus, *title, *row[ROWS], *edge;
    strip_t *coder;
    uint8_t *strip[STRIPS];
    mc_picture_t picture;
    mc_stats_t paint, decode;
    uint32_t scrolled, sunk, repaint_until;
    uint16_t epoch;
    uint8_t view, choice;
    bool running, listening, dirty, repaint;
} demo_t;
static demo_t demo;
static example_call_ui_t s_call_ui;

static void send(demo_t *s, uint8_t op, uint32_t sequence, uint8_t *m, uint32_t length)
{
    if (!mc_send(s->host, CHANNEL_UP, op, s->epoch, sequence, m, length)) s->host->log("core demo: message %u not sent", (unsigned)op);
}

static bool build_ui(demo_t *s)
{
    static const char *const names[ROWS] = {"Show a page", "Play video", "Measure the connection", "Close"};
    const int32_t w = s->display.width, h = s->display.height, step = mc_line(s->ui, false) + 14;
    mc_obj_t *root = s->ui->root_get();
    if (root == NULL) return false;
    s->ui->obj_clean(root);
    s->menu = mc_box(s->ui, root, 0, 0, w, h, MC_BLACK, 0, 0);
    s->title = mc_label(s->ui, s->menu, true, MC_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
    s->focus = mc_box(s->ui, s->menu, 0, 0, 10, 10, MC_BLACK, MC_PRIMARY, 8);
    int32_t y = 14 + mc_text(s->ui, s->title, "Core Library", true, MC_MARGIN, 14, w - 2 * MC_MARGIN, 1) + 10;
    for (uint32_t i = 0; i < ROWS; ++i, y += step) {
        s->row[i] = mc_label(s->ui, s->menu, false, MC_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT);
        (void)mc_text(s->ui, s->row[i], names[i], false, MC_MARGIN + 14, y, w - 2 * MC_MARGIN - 28, 1);
        if (s->row[i] == NULL) return false;
    }
    s->edge = mc_window(s->ui, root, w, h);
    return s->title != NULL && s->focus != NULL && s->edge != NULL;
}

static void show_view(demo_t *s, uint8_t view)
{
    if (s->view != view) { s->ui->obj_invalidate(s->ui->root_get()); s->repaint = true; }
    s->view = view; s->dirty = true;
    /* The Host may draw its own cleared page after ours: repaint for a moment. */
    s->repaint_until = s->host->monotonic_ms() + 300U;
}

static void page_row(void *context, uint8_t *row, uint32_t y)
{
    const demo_t *s = context;
    const uint32_t bytes = s->display.width / 2U;
    const uint8_t *from = y / STRIP_ROWS < STRIPS ? s->strip[y / STRIP_ROWS] : NULL;
    for (uint32_t i = 0; i < bytes; ++i) row[i] = from != NULL ? from[y % STRIP_ROWS * bytes + i] : 0U;
}
static void video_row(void *context, uint8_t *row, uint32_t y)
{
    const demo_t *s = context;
    const uint32_t w = s->picture.width, h = s->picture.height, x0 = ((s->display.width - 2U * w) / 2U) & ~3U, y0 = (s->display.height - 2U * h) / 2U;
    for (uint32_t i = 0; i < s->display.width / 2U; ++i) row[i] = 0;
    if (y >= y0 && y < y0 + 2U * h) gsv_draw_double(&s->picture.video, (uint16_t *)(void *)(row + x0 / 2U), y - y0, 0, w);
}
static void edge_over(void *context, const gm_plugin_framebuffer_surface_t *f)
{
    const demo_t *s = context;
    mc_window_edge(f, s->display.width, s->display.height);
}

static void leave(demo_t *s) { s->running = false; s->host->app_exit(); }

static void use(demo_t *s, mc_input_t in)
{
    uint8_t m[MC_HEADER + 4U] = {0};
    const uint32_t now = s->host->monotonic_ms();
    if (in == MC_IN_NONE || !s->running || s_call_ui.active) return;
    m[MC_HEADER] = (uint8_t)in; send(s, UP_INPUT, 0, m, sizeof(m));
    if (in == MC_IN_LONG) { leave(s); return; }
    if (s->view != VIEW_MENU) { if (in == MC_IN_BACK || in == MC_IN_PRESS) { show_view(s, VIEW_MENU); m[MC_HEADER] = ROWS; send(s, UP_CHOICE, 0, m, sizeof(m)); } return; }
    if (mc_is_scroll(in)) {
        if (!mc_step(&s->scrolled, now, 90U)) return;
        s->choice = (uint8_t)((s->choice + (in == MC_IN_WHEEL_DOWN ? 1U : ROWS - 1U)) % ROWS); s->dirty = true;
    } else if (in == MC_IN_BACK) leave(s);
    else if (in == MC_IN_PRESS) {
        if (s->choice == ROWS - 1U) { leave(s); return; }
        m[MC_HEADER] = s->choice; send(s, UP_CHOICE, 0, m, sizeof(m));
    }
}
static void on_input(void *context, const gm_plugin_input_event_t *e) { use(context, mc_from_event(e)); }

static void refuse(demo_t *s, const mc_message_t *in)
{
    uint8_t m[MC_HEADER + 1U] = {0};
    m[MC_HEADER] = in->op; send(s, UP_REFUSED, in->sequence, m, sizeof(m));
}

static void send_info(demo_t *s)
{
    uint8_t m[MC_HEADER + 8U] = {0};
    mc_put16(m + 8, s->display.width); mc_put16(m + 10, s->display.height);
    m[12] = s->host->battery_percent != NULL ? s->host->battery_percent() : 255U; m[13] = s->input != NULL ? 1U : 0U;
    send(s, UP_INFO, 0, m, sizeof(m));
}

static void on_message(demo_t *s, const uint8_t *data, uint32_t length)
{
    mc_message_t in;
    uint8_t m[MC_HEADER + 40U]; /* not cleared: that would need memset, which the glasses lack */
    const uint32_t now = s->host->monotonic_ms();
    if (!mc_parse(&in, data, length)) return;
    s->epoch = in.epoch;
    switch (in.op) {
    case DOWN_HELLO: send_info(s); break;
    case DOWN_MENU: show_view(s, VIEW_MENU); break;
    case DOWN_STRIP: { /* sequence: which strip */
        const uint32_t i = in.sequence, bytes = s->display.width / 2U * STRIP_ROWS;
        if (i >= STRIPS || (s->strip[i] == NULL && (s->strip[i] = s->host->alloc(bytes)) == NULL) ||
            !strip_decode(s->coder, in.body, in.size, s->strip[i], s->display.width, STRIP_ROWS)) { refuse(s, &in); break; }
        mc_stats_add(&s->decode, now, s->host->monotonic_ms());
        show_view(s, VIEW_PAGE); s->repaint = true;
        break;
    }
    case DOWN_FRAME: /* width:u16 height:u16 key:u8 data */
        if (in.size < 6U || mc_get16(in.body) * 2U > s->display.width || mc_get16(in.body + 2) * 2U > s->display.height ||
            !mc_picture_open(s->host, &s->picture, mc_get16(in.body), mc_get16(in.body + 2)) ||
            !mc_picture_decode(&s->picture, in.body + 5, in.size - 5U, in.body[4] != 0U)) { refuse(s, &in); break; }
        mc_stats_add(&s->decode, now, s->host->monotonic_ms());
        show_view(s, VIEW_VIDEO); s->repaint = true;
        break;
    case DOWN_PING: mc_put32(m + MC_HEADER, now); send(s, UP_PONG, in.sequence, m, MC_HEADER + 4U); break;
    case DOWN_SINK: /* sequence 0 starts, 1 counts, 2 asks for the sum */
        if (in.sequence == 0U) s->sunk = 0;
        s->sunk += length;
        if (in.sequence == 2U) { mc_put32(m + MC_HEADER, s->sunk); send(s, UP_SINK, 0, m, MC_HEADER + 4U); }
        break;
    case DOWN_REPORT:
        mc_stats_put(&s->paint, m + 8, now); mc_stats_put(&s->decode, m + 24, now); mc_put32(m + 40, mc_largest_block(s->host));
        send(s, UP_REPORT, in.sequence, m, 44U);
        mc_stats_reset(&s->paint, now); mc_stats_reset(&s->decode, now);
        break;
    default: break;
    }
}

static bool on_event(void *context, const gm_plugin_event_t *e)
{
    demo_t *s = context;
    if (e == NULL) return false;
    if (e->type == GM_PLUGIN_EVENT_BT_MESSAGE) {
        if (e->data.bt.channel != CHANNEL_DOWN) return false;
        on_message(s, e->data.bt.data, e->data.bt.length);
        return true;
    }
    if (e->type == GM_PLUGIN_EVENT_BUTTON) {
        const mc_input_t in = mc_from_button(e->data.button.button, e->data.button.action);
        use(s, in);
        return in != MC_IN_NONE;
    }
    if (e->type == GM_PLUGIN_EVENT_CONNECTION) { if (e->data.connection.connected) send_info(s); return true; }
    return false;
}

static void on_loop(void *context, uint32_t elapsed_ms)
{
    demo_t *s = context;
    const uint32_t now = s->host->monotonic_ms();
    (void)elapsed_ms;
    if (!s->running || s_call_ui.active) return;
    if (s_call_ui.redraw_pending) { s_call_ui.redraw_pending = false; s->dirty = s->repaint = true; s->repaint_until = now + 300U; }
    if (s->dirty) {
        s->dirty = false; mc_show(s->ui, s->menu, s->view == VIEW_MENU);
        for (uint32_t i = 0; i < ROWS; ++i) mc_shade(s->ui, s->row[i], GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, i == s->choice ? MC_PRIMARY : MC_SECONDARY);
        const int32_t line = mc_line(s->ui, false), top = 24 + mc_line(s->ui, true);
        mc_place(s->ui, s->focus, MC_MARGIN, top + (int32_t)s->choice * (line + 14) - 5, (int32_t)s->display.width - 2 * MC_MARGIN, line + 8);
        return; /* LVGL draws first */
    }
    if (s->view != VIEW_MENU && s->repaint) {
        if (mc_paint(s->host, s->display.width, 0, s->display.height, s->view == VIEW_PAGE ? page_row : video_row, edge_over, s) && (int32_t)(now - s->repaint_until) >= 0) s->repaint = false;
        mc_stats_add(&s->paint, now, s->host->monotonic_ms());
    }
}

static void on_stop(void *context)
{
    demo_t *s = context;
    if (s->coder == NULL) return;
    s->running = false;
    mc_listen(s->input, false, &s->listening, on_input, s);
    example_call_ui_stop(&s_call_ui);
    mc_obj_t *root = s->ui->root_get();
    if (root != NULL) s->ui->obj_clean(root);
    mc_picture_close(s->host, &s->picture);
    for (uint32_t i = 0; i < STRIPS; ++i) { if (s->strip[i] != NULL) s->host->free(s->strip[i]); s->strip[i] = NULL; }
    s->host->free(s->coder); s->coder = NULL;
}

static gm_plugin_result_t on_start(void *context)
{
    demo_t *s = context;
    if (s->host->display_get_info(&s->display) != GM_PLUGIN_OK || s->display.pixel_format != GM_PLUGIN_PIXEL_GRAY_4 || s->display.width > STRIP_MAX_WIDTH || s->display.height > STRIPS * STRIP_ROWS) return GM_PLUGIN_ENOTSUP;
    const gm_plugin_result_t result = example_call_ui_start(&s_call_ui);
    if (result != GM_PLUGIN_OK) return result;
    s->view = VIEW_MENU; s->choice = 0; s->epoch = 0; s->sunk = 0; s->repaint = false; s->dirty = true;
    const uint32_t now = s->host->monotonic_ms();
    s->scrolled = now - 1000U; mc_stats_reset(&s->paint, now); mc_stats_reset(&s->decode, now);
    if ((s->coder = s->host->alloc(sizeof(strip_t))) == NULL) { example_call_ui_stop(&s_call_ui); return GM_PLUGIN_ENOMEM; }
    if (!build_ui(s)) { on_stop(s); return GM_PLUGIN_ENOMEM; }
    mc_listen(s->input, true, &s->listening, on_input, s);
    s->running = true; send_info(s);
    return GM_PLUGIN_OK;
}

static void on_suspend(void *context) { demo_t *s = context; s->running = s->listening = false; }
static void on_resume(void *context)
{
    demo_t *s = context;
    mc_listen(s->input, true, &s->listening, on_input, s);
    s->running = s->dirty = s->repaint = true; s->repaint_until = s->host->monotonic_ms() + 300U;
    send_info(s);
}

gm_plugin_result_t gm_plugin_entry(const gm_plugin_host_api_t *host, gm_plugin_descriptor_t *plugin)
{
    const gm_plugin_capabilities_t required = GM_PLUGIN_CAP_BLUETOOTH | GM_PLUGIN_CAP_DISPLAY_BITMAP | GM_PLUGIN_CAP_BUTTON;
    if (host == NULL || plugin == NULL || host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE || plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->abi_version, GM_PLUGIN_ABI_MIN_VERSION) || (host->capabilities & required) != required ||
        host->log == NULL || host->monotonic_ms == NULL || host->alloc == NULL || host->free == NULL || host->display_get_info == NULL || host->bt_send == NULL ||
        host->app_exit == NULL || host->graphics.lvgl == NULL || host->graphics.framebuffer.lock == NULL || host->graphics.framebuffer.unlock == NULL || host->extension_get == NULL) return GM_PLUGIN_ENOTSUP;
    if (host->graphics.lvgl->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE || !GM_PLUGIN_VERSION_COMPATIBLE(host->graphics.lvgl->api_version, GM_PLUGIN_LVGL_API_MIN_VERSION)) return GM_PLUGIN_EVERSION;
    demo.host = host; demo.ui = host->graphics.lvgl; s_call_ui.host = host;
    (void)gm_plugin_input_get(host, &demo.input);
    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION; plugin->context = &demo;
    plugin->on_start = on_start; plugin->on_stop = on_stop; plugin->on_suspend = on_suspend; plugin->on_resume = on_resume;
    plugin->on_loop = on_loop; plugin->on_event = on_event;
    return GM_PLUGIN_OK;
}
