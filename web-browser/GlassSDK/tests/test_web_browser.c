/* Pipe-driven Host for the actual Source Web Browser plugin. The driver is
 * PhoneSDK/tools/test/web-browser-host.mjs. Time is virtual. */
#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static uint32_t now_ms;
#include "../examples/web_browser/web_browser.c"
#define W 600U
#define H 350U
static uint8_t fb[W / 2U * H];
static uint32_t locks, presents, dirty_pixels, exits, heap, heap_peak, heap_limit = 1U << 30, lvgl_calls, subscribed, imu_modes;
static unsigned blocks; static bool locked, send_fails; static uint16_t lock_y, lock_h;
static gm_plugin_input_callback_t input_cb; static void *input_context;
static gm_plugin_system_event_callback_t call_cb; static void *call_context;
static void out(uint8_t kind, const void *data, uint32_t length) {
    fputc(kind, stdout); fwrite(&length, 4, 1, stdout); if (length) fwrite(data, 1, length, stdout);
}
static void log_message(const char *f, ...) { char t[256]; va_list a; va_start(a, f); int n = vsnprintf(t, sizeof(t), f, a); va_end(a); out(2, t, (uint32_t)n); }
static uint32_t clock_ms(void) { return now_ms; }
static void *allocate(size_t n) {
    if (heap + n > heap_limit) return NULL;
    size_t *p = malloc(n + 16U); assert(p); *p = n; heap += (uint32_t)n; if (heap > heap_peak) heap_peak = heap; ++blocks; return (char *)p + 16;
}
static void release_block(void *p) { if (!p) return; size_t *b = (size_t *)((char *)p - 16); heap -= (uint32_t)*b; --blocks; free(b); }
static gm_plugin_result_t info(gm_plugin_display_info_t *d) { d->width = W; d->height = H; d->refresh_hz = 30; d->pixel_format = GM_PLUGIN_PIXEL_GRAY_4; d->logical_display_count = 1; return GM_PLUGIN_OK; }
static gm_plugin_result_t lock(uint16_t y, gm_plugin_framebuffer_surface_t *s) {
    assert(!locked && y < H && !s_call_ui.active); locked = true; ++locks;
    lock_y = (uint16_t)(y / 73U * 73U); lock_h = (uint16_t)(H - lock_y < 73U ? H - lock_y : 73U); /* odd slices */
    *s = (gm_plugin_framebuffer_surface_t){fb + lock_y * (W / 2U), lock_y, W, lock_h, W / 2U}; return GM_PLUGIN_OK;
}
static gm_plugin_result_t unlock(const gm_plugin_rect_t *d, bool present) {
    assert(locked); locked = false; if (!d) return GM_PLUGIN_OK;
    assert(d->x >= 0 && d->width && d->height && (uint32_t)d->x + d->width <= W && d->y >= lock_y && (uint32_t)d->y + d->height <= (uint32_t)lock_y + lock_h);
    dirty_pixels += (uint32_t)d->width * d->height; if (present) ++presents; return GM_PLUGIN_OK;
}
static gm_plugin_result_t bt_send(gm_plugin_bt_channel_t c, const void *d, uint32_t n) { assert(c == 0x5743U && d && n); if (send_fails) return GM_PLUGIN_EIO; out(1, d, n); return GM_PLUGIN_OK; }
static gm_plugin_result_t imu(gm_plugin_imu_modes_t m) { imu_modes = m; return GM_PLUGIN_OK; }
static int16_t gyro[3]; static bool imu_none;
static gm_plugin_result_t imu_read(gm_plugin_imu_sample_t *m) { if (!(imu_modes & GM_PLUGIN_IMU_ENABLE_RAW)) return GM_PLUGIN_ESTATE; if (imu_none) return GM_PLUGIN_EBUSY; memset(m, 0, sizeof(*m)); memcpy(m->gyro_raw, gyro, sizeof(gyro)); return GM_PLUGIN_OK; }
static uint8_t battery(void) { return 80; }
static void app_exit_(void) { ++exits; }
/* LVGL: keep the object tree so layout can be inspected, and reject use while
 * a framebuffer slice is locked. Glyph widths are estimates, not MiSans. */
struct node { int parent, x, y, w, h, icon, fill, border; uint32_t from, to; bool used, hidden, label; const void *font; int space; char text[720]; };
static struct node nodes[128];
static const char small_font, large_font;
#define UI() do { assert(!locked); ++lvgl_calls; } while (0)
static struct node *N(const gm_plugin_lvgl_obj_t *o) { struct node *n = (struct node *)(uintptr_t)o; assert(n >= nodes && n < nodes + 128 && n->used); return n; }
static gm_plugin_lvgl_obj_t *root(void) { UI(); nodes[0].used = true; nodes[0].parent = -1; nodes[0].w = W; nodes[0].h = H; return (gm_plugin_lvgl_obj_t *)nodes; }
static gm_plugin_lvgl_obj_t *create(gm_plugin_lvgl_obj_t *p) {
    UI(); struct node *parent = N(p);
    for (int i = 1; i < 128; ++i) if (!nodes[i].used) { memset(&nodes[i], 0, sizeof(nodes[i])); nodes[i].used = true; nodes[i].parent = (int)(parent - nodes); nodes[i].icon = -1; nodes[i].from = nodes[i].to = UINT32_MAX; nodes[i].font = &small_font; return (gm_plugin_lvgl_obj_t *)&nodes[i]; }
    assert(false); return NULL;
}
static void delete_(gm_plugin_lvgl_obj_t *o) { UI(); N(o)->used = false; }
static void sel_from(gm_plugin_lvgl_obj_t *o, uint32_t i) { UI(); N(o)->from = i; }
static void sel_to(gm_plugin_lvgl_obj_t *o, uint32_t i) { UI(); N(o)->to = i; }
static gm_plugin_lvgl_obj_t *label(gm_plugin_lvgl_obj_t *p) { gm_plugin_lvgl_obj_t *o = create(p); N(o)->label = true; return o; }
static void clean(gm_plugin_lvgl_obj_t *o) { UI(); assert(N(o) == nodes); for (int i = 1; i < 128; ++i) nodes[i].used = false; }
/* A repaint of the whole screen covers directly painted pixels with the black background. */
static void onec(const gm_plugin_lvgl_obj_t *o) { UI(); if (N(o) == nodes) memset(fb, 0, sizeof(fb)); }
static void set_xy(gm_plugin_lvgl_obj_t *o, gm_plugin_lvgl_coord_t x, gm_plugin_lvgl_coord_t y) { UI(); N(o)->x = x; N(o)->y = y; }
static void set_wh(gm_plugin_lvgl_obj_t *o, gm_plugin_lvgl_coord_t w, gm_plugin_lvgl_coord_t h) { UI(); assert(w > 0 && h > 0); N(o)->w = w; N(o)->h = h; }
static void add_flag(gm_plugin_lvgl_obj_t *o, gm_plugin_lvgl_flag_t f) { UI(); if (f & GM_PLUGIN_LVGL_FLAG_HIDDEN) N(o)->hidden = true; }
static void clear_flag(gm_plugin_lvgl_obj_t *o, gm_plugin_lvgl_flag_t f) { UI(); if (f & GM_PLUGIN_LVGL_FLAG_HIDDEN) N(o)->hidden = false; }
static void style_set_(gm_plugin_lvgl_obj_t *o, gm_plugin_lvgl_style_prop_t p, gm_plugin_lvgl_style_value_t v, gm_plugin_lvgl_selector_t s) {
    UI(); struct node *n = N(o); if (s != GM_PLUGIN_LVGL_SELECTOR_MAIN) return;
    if (p == GM_PLUGIN_LVGL_STYLE_TEXT_FONT) { assert(v.ptr == &small_font || v.ptr == &large_font); n->font = v.ptr; }
    else if (p == GM_PLUGIN_LVGL_STYLE_TEXT_LINE_SPACE) n->space = v.num;
    else if (p == GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH) n->border = v.num;
    else if (p == GM_PLUGIN_LVGL_STYLE_BG_COLOR || p == GM_PLUGIN_LVGL_STYLE_TEXT_COLOR) n->fill = v.color.full;
}
static void text(gm_plugin_lvgl_obj_t *o, const char *t) { UI(); assert(N(o)->label && t && strlen(t) < 720); strcpy(N(o)->text, t); if (*t) out(3, t, (uint32_t)strlen(t)); }
static void mode(gm_plugin_lvgl_obj_t *o, gm_plugin_lvgl_label_mode_t m) { UI(); (void)N(o); (void)m; }
static gm_plugin_lvgl_coord_t font_line(const gm_plugin_lvgl_font_t *f) { return (const void *)f == &large_font ? 38 : 30; }
/* Greedy word wrap with 11.5 or 14.5 pixels per character. Returns the length of one line. */
static uint32_t one_line(const char *t, int unit, int max, int *used) {
    uint32_t i = 0, good = 0; int x = 0, good_x = 0;
    while (t[i]) {
        if (t[i] == '\n') { *used = x / 2; return i + 1; }
        if (t[i] == ' ') { good = i + 1; good_x = x; }
        uint32_t n = 1; while ((t[i + n] & 0xC0) == 0x80) ++n;
        if (2 * (x + unit) > 2 * max * 2) { if (good) { *used = good_x / 2; return good; } *used = x / 2; return i ? i : n; }
        x += unit; i += n;
    }
    *used = x / 2; return i;
}
static uint32_t next_line(const char *t, const gm_plugin_lvgl_font_t *f, gm_plugin_lvgl_coord_t ls, gm_plugin_lvgl_coord_t max, gm_plugin_lvgl_coord_t *used, gm_plugin_lvgl_text_flag_t flags) {
    UI(); (void)ls; (void)flags; int w = 0; const uint32_t n = one_line(t, (const void *)f == &large_font ? 29 : 23, max, &w); if (used) *used = (gm_plugin_lvgl_coord_t)w; return n;
}
static void measure_(gm_plugin_lvgl_point_t *size, const char *t, const gm_plugin_lvgl_font_t *f, gm_plugin_lvgl_coord_t ls, gm_plugin_lvgl_coord_t space, gm_plugin_lvgl_coord_t max, gm_plugin_lvgl_text_flag_t flags) {
    assert(size && t && f && max > 0); (void)ls; (void)flags; int lines = 0, widest = 0;
    do { int w = 0; t += one_line(t, (const void *)f == &large_font ? 29 : 23, max, &w); if (w > widest) widest = w; ++lines; } while (*t);
    size->x = (gm_plugin_lvgl_coord_t)widest; size->y = (gm_plugin_lvgl_coord_t)(lines * (font_line(f) + space) - space);
}
static bool icon_ok(const gm_plugin_lvgl_image_dsc_t *d) { return d && d->struct_size >= GM_PLUGIN_LVGL_IMAGE_DSC_MIN_SIZE && d->format == GM_PLUGIN_LVGL_IMAGE_INDEXED_4BIT && !d->reserved && !((uintptr_t)d->data & 3U) && d->data[3] == 255U && d->data_size == 64U + (d->width + 1U) / 2U * d->height; }
static int icon_index(const uint8_t *p) { uint32_t n = 0; for (int i = 0; i < 4096; ++i) n += p[64 + i % 64]; return (int)(n & 0xffff); }
static gm_plugin_lvgl_obj_t *image(gm_plugin_lvgl_obj_t *p, const gm_plugin_lvgl_image_dsc_t *d) { assert(icon_ok(d)); gm_plugin_lvgl_obj_t *o = create(p); N(o)->icon = icon_index(d->data); N(o)->w = d->width; N(o)->h = d->height; return o; }
static gm_plugin_result_t image_source(gm_plugin_lvgl_obj_t *o, const gm_plugin_lvgl_image_dsc_t *d) { UI(); assert(icon_ok(d) && N(o)->icon >= 0); N(o)->icon = icon_index(d->data); return GM_PLUGIN_OK; }
/* One line per visible object: kind, absolute rectangle, needed text size. */
static void dump_ui(void) {
    static char all[65536]; size_t used = 0;
    for (int i = 1; i < 128; ++i) {
        const struct node *n = &nodes[i]; if (!n->used) continue;
        int x = n->x, y = n->y; bool visible = !n->hidden; gm_plugin_lvgl_point_t need = {0, 0};
        for (int p = n->parent; p >= 0; p = nodes[p].parent) { x += nodes[p].x + nodes[p].border; y += nodes[p].y + nodes[p].border; visible = visible && !nodes[p].hidden; }
        if (!visible || (n->label && !n->text[0])) continue;
        if (n->label) measure_(&need, n->text, (const gm_plugin_lvgl_font_t *)n->font, 0, (gm_plugin_lvgl_coord_t)n->space, (gm_plugin_lvgl_coord_t)n->w, 0);
        used += (size_t)snprintf(all + used, sizeof(all) - used, "%s\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%s%c", n->label ? "label" : n->icon >= 0 ? "icon" : "box", x, y, n->w, n->h, need.x, need.y, n->fill, n->border, n->font == &large_font, n->icon, (int)n->from, (int)n->to, n->text, 30);
        assert(used < sizeof(all));
    }
    out(7, all, (uint32_t)used);
}
static gm_plugin_lvgl_api_t ui;
static gm_plugin_libc_extension_api_t libc_api;
static gm_plugin_result_t sub_input(gm_plugin_input_classes_t m, gm_plugin_input_callback_t cb, void *x) { subscribed = m; input_cb = cb; input_context = x; return GM_PLUGIN_OK; }
static void unsub_input(void) { subscribed = 0; input_cb = NULL; }
static const gm_plugin_input_extension_api_t input_api = {sub_input, unsub_input};
static gm_plugin_result_t sub_call(gm_plugin_system_event_callback_t cb, void *x) { call_cb = cb; call_context = x; gm_plugin_system_event_t e = {sizeof(e), GM_PLUGIN_SYSTEM_EVENT_CALL_UI, 0, false}; cb(x, &e); return GM_PLUGIN_OK; }
static void unsub_call(void) { call_cb = NULL; }
static const gm_plugin_system_events_extension_api_t call_api = {sub_call, unsub_call};
static bool old_firmware;
static gm_plugin_result_t extension(gm_plugin_extension_id_t id, const void **api) {
    *api = NULL;
    if (!old_firmware) *api = id == GM_PLUGIN_EXTENSION_LIBC ? (const void *)&libc_api :
        id == GM_PLUGIN_EXTENSION_INPUT ? (const void *)&input_api : id == GM_PLUGIN_EXTENSION_SYSTEM_EVENTS ? (const void *)&call_api : NULL;
    return *api ? GM_PLUGIN_OK : GM_PLUGIN_ENOTSUP;
}
int main(int argc, char **argv) {
    gm_plugin_host_api_t host = {0}; gm_plugin_descriptor_t p = {0};
    for (int i = 1; i < argc; ++i) { if (!strcmp(argv[i], "old")) old_firmware = true; else heap_limit = (uint32_t)atoi(argv[i]); }
    ui.struct_size = sizeof(ui); ui.api_version = GM_PLUGIN_LVGL_API_VERSION; ui.root_get = root; ui.obj_create = create; ui.obj_clean = clean;
    ui.obj_set_pos = set_xy; ui.obj_set_size = set_wh; ui.obj_add_flag = add_flag; ui.obj_clear_flag = clear_flag; ui.obj_invalidate = onec; ui.style_set = style_set_;
    ui.font_default = (const gm_plugin_lvgl_font_t *)&small_font; ui.font_large = (const gm_plugin_lvgl_font_t *)&large_font; ui.font_get_line_height = font_line; ui.text_get_size = measure_; ui.text_get_next_line = next_line; ui.obj_delete = delete_; ui.label_set_selection_start = sel_from; ui.label_set_selection_end = sel_to;
    if (!old_firmware) { ui.image_create = image; ui.image_set_source = image_source; } else { ui.api_version = GM_PLUGIN_VERSION(1U, 0U); ui.struct_size = GM_PLUGIN_LVGL_API_MIN_SIZE; }
    ui.label_create = label; ui.label_set_text = text; ui.label_set_long_mode = mode;
    libc_api.memcpy = memcpy; libc_api.snprintf = snprintf;
    host.struct_size = sizeof(host); host.abi_version = GM_PLUGIN_ABI_VERSION; host.capabilities = 0xff; host.log = log_message; host.monotonic_ms = clock_ms;
    host.alloc = allocate; host.free = release_block; host.display_get_info = info; host.graphics.lvgl = &ui; host.graphics.framebuffer.lock = lock;
    host.graphics.framebuffer.unlock = unlock; host.bt_send = bt_send; host.imu_enable = imu; host.imu_read = imu_read; host.battery_percent = battery; host.app_exit = app_exit_; host.extension_get = extension;
    p.struct_size = sizeof(p); assert(gm_plugin_entry(&host, &p) == GM_PLUGIN_OK && blocks == 0);
    now_ms = 0xFFFFF000U; /* the 32-bit clock wraps early in every run */
    int32_t started = p.on_start(p.context); out(4, &started, 4); if (started) assert(blocks == 0);
    out(0, NULL, 0); fflush(stdout);
    for (;;) {
        uint32_t n; int op = getchar(); if (op == EOF) break; assert(fread(&n, 4, 1, stdin) == 1);
        uint8_t *d = malloc(n ? n : 1U); assert(d && fread(d, 1, n, stdin) == n); /* exact size: overreads are caught */
        uint32_t v = 0; if (n >= 4) memcpy(&v, d, 4);
        gm_plugin_event_t e = {.struct_size = sizeof(e), .timestamp_ms = now_ms};
        switch (op) {
        case 'M': e.type = GM_PLUGIN_EVENT_BT_MESSAGE; e.data.bt.channel = 0x5742; e.data.bt.data = d; e.data.bt.length = n; p.on_event(p.context, &e); break;
        case 'L': if ((int32_t)(v + 0xFFFFF000U - now_ms) > 0) now_ms = v + 0xFFFFF000U; p.on_loop(p.context, 16); break;
        case 'B': e.type = GM_PLUGIN_EVENT_BUTTON; e.data.button.button = d[0]; e.data.button.action = d[1]; p.on_event(p.context, &e); break;
        case 'G': e.type = GM_PLUGIN_EVENT_IMU_GESTURE; e.data.imu_gesture.gesture = d[0]; e.data.imu_gesture.active = true; p.on_event(p.context, &e); break;
        case 'N': e.type = GM_PLUGIN_EVENT_CONNECTION; e.data.connection.connected = d[0]; p.on_event(p.context, &e); break;
        case 'I': if (input_cb) { gm_plugin_input_event_t i = {.struct_size = sizeof(i), .key = d[4], .phase = d[5], .source = d[6], .axis = d[7], .value = (int32_t)v, .usage_page = n > 8 ? (uint16_t)(d[8] | d[9] << 8) : 0, .usage_id = n > 10 ? (uint16_t)(d[10] | d[11] << 8) : 0, .modifiers = n > 12 ? d[12] : 0}; input_cb(input_context, &i); } break;
        case 'C': if (call_cb) { gm_plugin_system_event_t c = {sizeof(c), GM_PLUGIN_SYSTEM_EVENT_CALL_UI, now_ms, d[0]}; call_cb(call_context, &c); } break;
        case 'S': p.on_suspend(p.context); break;
        case 'R': p.on_resume(p.context); break;
        case 'H': assert(n == 6); memcpy(gyro, d, 6); break;
        case 'K': memset(fb, 0xAA, sizeof(fb)); break;
        case 'F': out(5, fb, sizeof(fb)); break;
        case 'U': dump_ui(); break;
        case 'Q': { uint32_t q[] = {locks, presents, dirty_pixels, exits, heap, heap_peak, subscribed, imu_modes, blocks}; out(6, q, sizeof(q)); break; }
        case 'X': p.on_stop(p.context); assert(blocks == 0 && subscribed == 0 && call_cb == NULL && !locked); break;
        case 'O': started = p.on_start(p.context); out(4, &started, 4); break;
        default: assert(false);
        }
        free(d); assert(!locked); out(0, NULL, 0); fflush(stdout);
    }
    return 0;
}
