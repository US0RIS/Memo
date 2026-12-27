/* Source Studio on the glasses: shows any widget. The phone sends a view as a tree of a few
 * kinds of parts and afterwards only what changed; layout, scrolling and focus happen here. */
#include "../common/call_ui.h"
#include "gm_plugin.h"
#include "gm_plugin_input.h"
#include "gm_plugin_lvgl_api.h"
#include "core/mc_bytes.h"
#include "core/mc_input.h"
#include "core/mc_stats.h"
#include "core/mc_strip.h"
#include "core/mc_ui.h"
#include "nodes.h"
#define TOP 14
#define BOTTOM 14
#define DOTS 16
#define MAX_DOTS 8U
#define ASSETS 6U
#define ASSET_BYTES 60000U
#define STEP_NODES 24U   /* parts made per turn of the loop, so that no turn takes long */
#define GUARD_MS 600U    /* a question cannot be answered by a press that was already under way */
#define SILENCE_MS 1500U

typedef struct { mc_obj_t *o; void *memory; int16_t x, y, w, h; bool dirty; } part_t;
typedef struct { uint8_t *data; uint32_t bytes; uint16_t id, w, h, have; } asset_t;
typedef struct {
    const gm_plugin_host_api_t *host;
    mc_ui_t *ui;
    const gm_plugin_input_extension_api_t *input;
    gm_plugin_display_info_t display;
    mc_obj_t *frame, *content, *old, *toast, *toast_text, *hello, *focus, *dot[MAX_DOTS];
    uint8_t *body, *spare;       /* the view as bytes, and room for the next version */
    strip_t *coder;
    node_t nodes[2][MAX_NODES], *node, *next;    /* the present tree, and room to read another */
    part_t parts[2][MAX_NODES], *part, *old_part;
    asset_t asset[ASSETS];
    char text[608];
    mc_stats_t build, patch;
    uint32_t size, revision, arrived, shown_at, scrolled, edge_at, toast_until, asked, sunk, views_seen;
    int32_t scroll, target, height, room;
    uint16_t epoch;
    uint8_t count, views, index, flags, focused, made, changed;
    bool running, listening, building, answer, connected, waiting, patched;
} app_t;
static app_t app;
static example_call_ui_t s_call_ui;

static void send(app_t *s, uint8_t op, uint32_t sequence, uint8_t *m, uint32_t length)
{
    if (!mc_send(s->host, CHANNEL_UP, op, s->epoch, sequence, m, length)) s->host->log("source studio: message %u not sent", (unsigned)op);
}
static void send_byte(app_t *s, uint8_t op, uint8_t value)
{
    uint8_t m[MC_HEADER + 1U];
    m[MC_HEADER] = value; send(s, op, s->revision, m, sizeof(m));
}
static void refuse(app_t *s, const mc_message_t *in, uint8_t reason)
{
    uint8_t m[MC_HEADER + 2U];
    m[MC_HEADER] = in->op; m[MC_HEADER + 1U] = reason; send(s, UP_REFUSED, in->sequence, m, sizeof(m));
}

/* Parts on the screen ------------------------------------------------------------- */
static void part_free(app_t *s, part_t *p)
{
    if (p->o != NULL) s->ui->obj_delete(p->o);
    if (p->memory != NULL) s->host->free(p->memory);
    p->o = NULL; p->memory = NULL;
}
/* An invisible box, so that several objects can be moved and removed as one. */
static mc_obj_t *group(app_t *s, const node_t *n)
{
    mc_obj_t *o = mc_box(s->ui, s->content, n->x, n->y, n->fw, n->fh, MC_BLACK, 0, 0);
    if (o != NULL) mc_style(s->ui, o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_TRANSPARENT);
    return o;
}
static mc_obj_t *stroke(app_t *s, mc_obj_t *parent, int32_t w, int32_t h, uint8_t level, int32_t width, const gm_plugin_lvgl_point_t *points, uint32_t count)
{
    mc_obj_t *o = parent != NULL ? s->ui->line_create(parent) : NULL;
    if (o == NULL) return NULL;
    mc_place(s->ui, o, 0, 0, w, h);
    mc_shade(s->ui, o, GM_PLUGIN_LVGL_STYLE_LINE_COLOR, level); mc_style(s->ui, o, GM_PLUGIN_LVGL_STYLE_LINE_WIDTH, width); mc_style(s->ui, o, GM_PLUGIN_LVGL_STYLE_LINE_ROUNDED, 1);
    s->ui->line_set_points(o, points, (uint16_t)count);
    return o;
}
static uint8_t *picture_memory(app_t *s, uint32_t w, uint32_t h, uint8_t level)
{
    uint8_t *p = s->host->alloc(64U + (w + 1U) / 2U * h);
    if (p == NULL) return NULL;
    for (uint32_t i = 0; i < 16U; ++i) { p[i * 4U] = p[i * 4U + 1U] = p[i * 4U + 2U] = (uint8_t)(i * 17U * level / 15U); p[i * 4U + 3U] = 255U; }
    return p;
}
static mc_obj_t *picture(app_t *s, const node_t *n, const uint8_t *data, uint32_t w, uint32_t h)
{
    const gm_plugin_lvgl_image_dsc_t d = {.struct_size = sizeof(d), .width = (uint16_t)w, .height = (uint16_t)h, .format = GM_PLUGIN_LVGL_IMAGE_INDEXED_4BIT, .data = data, .data_size = 64U + (w + 1U) / 2U * h};
    if (!GM_PLUGIN_VERSION_COMPATIBLE(s->ui->api_version, GM_PLUGIN_LVGL_API_VERSION) || s->ui->struct_size < GM_PLUGIN_LVGL_API_1_1_SIZE || s->ui->image_create == NULL) return NULL;
    mc_obj_t *o = s->ui->image_create(s->content, &d);
    if (o != NULL) s->ui->obj_set_pos(o, n->x, n->y);
    return o;
}
static uint32_t icon_alpha(const uint8_t *bits, uint32_t x, uint32_t y) { const uint32_t i = y * 56U + x; return bits[i / 4U] >> (6U - 2U * (i & 3U)) & 3U; }
static void make_icon(app_t *s, const node_t *n, part_t *p)
{
    const uint8_t *bits = icon_bits[n->own[0]];
    const uint32_t size = n->own[1] != 0U ? 56U : 28U;
    uint8_t *m = p->memory = picture_memory(s, size, size, n->own[2]);
    if (m == NULL) return;
    for (uint32_t y = 0; y < size; ++y) for (uint32_t x = 0; x < size; x += 2U) {
        uint32_t v[2];
        for (uint32_t k = 0; k < 2U; ++k) {
            const uint32_t q = x + k;
            v[k] = size == 56U ? icon_alpha(bits, q, y) * 5U : (icon_alpha(bits, 2U * q, 2U * y) + icon_alpha(bits, 2U * q + 1U, 2U * y) + icon_alpha(bits, 2U * q, 2U * y + 1U) + icon_alpha(bits, 2U * q + 1U, 2U * y + 1U)) * 5U / 4U;
        }
        m[64U + y * size / 2U + x / 2U] = (uint8_t)(v[0] << 4 | v[1]);
    }
    p->o = picture(s, n, m, size, size);
}
static void make_big(app_t *s, const node_t *n, part_t *p)
{
    const uint8_t *text = text_bytes(n), *end = text + text_length(n);
    const int32_t width = mc_clamp((n->h * 10 + 50) / 100, 3, 30);
    gm_plugin_lvgl_point_t *to = p->memory = s->host->alloc(9U * 3U * 14U * sizeof(*to)); /* 9 characters of up to 3 strokes and 14 points */
    uint32_t used = 0; int32_t x = 0;
    p->o = group(s, n);
    if (to == NULL || p->o == NULL) return;
    while (text < end) {
        const uint32_t c = big_next(&text, end);
        for (uint32_t i = 0; i < sizeof(big_chars); ++i) if (big_chars[i] == c) for (uint32_t k = big_first[i]; k < big_first[i + 1U]; ++k) {
            const uint32_t count = big_strokes[k][1]; const uint8_t *from = big_points + 2U * big_strokes[k][0];
            if (used + count > 9U * 3U * 14U) return;
            for (uint32_t j = 0; j < count; ++j) { to[used + j].x = (int16_t)(x + from[2U * j] * n->h / 100); to[used + j].y = (int16_t)(from[2U * j + 1U] * n->h / 100); }
            (void)stroke(s, p->o, n->fw, n->fh, n->own[0], width, to + used, count); used += count;
        }
        x += big_width(c, n->h);
    }
}
static int32_t chart_y(const node_t *n, uint32_t v) { return 3 + ((n->fh - 6) * (250 - (int32_t)v) + 125) / 250; }
static void make_chart(app_t *s, const node_t *n, part_t *p)
{
    const uint32_t style = n->own[0], marker = n->own[1], count = n->own[2]; const uint8_t *v = n->own + 3;
    p->o = group(s, n);
    if (p->o == NULL) return;
    if (style == 1U) {
        for (uint32_t i = 0; i < count; ++i) {
            if (v[i] > 250U) continue;
            const int32_t left = n->fw * (int32_t)i / (int32_t)count, step = n->fw * (int32_t)(i + 1U) / (int32_t)count - left, w = step * 65 / 100 > 2 ? step * 65 / 100 : 2, y = chart_y(n, v[i]);
            (void)mc_box(s->ui, p->o, left + (step - w) / 2, y, w, n->fh - y > 2 ? n->fh - y : 2, marker == 255U || marker == i ? MC_PRIMARY : MC_SECONDARY, 0, 0);
        }
        return;
    }
    gm_plugin_lvgl_point_t *to = p->memory = s->host->alloc(count * sizeof(*to));
    if (to == NULL) return;
    if (style == 0U) (void)mc_box(s->ui, p->o, 0, n->fh - 2, n->fw, 2, MC_LINE, 0, 0);
    uint32_t first = 0;
    for (uint32_t i = 0; i <= count; ++i) {
        if (i < count && v[i] <= 250U) { to[i].x = (int16_t)(2 + (n->fw - 4) * (int32_t)i / (int32_t)(count > 1U ? count - 1U : 1U)); to[i].y = (int16_t)chart_y(n, v[i]); continue; }
        if (i - first > 1U) (void)stroke(s, p->o, n->fw, n->fh, MC_PRIMARY, 3, to + first, i - first);
        first = i + 1U;
    }
    if (marker < count && v[marker] <= 250U) (void)mc_box(s->ui, p->o, to[marker].x - 6, to[marker].y - 6, 12, 12, MC_PRIMARY, 0, 6);
}
static void make_gauge(app_t *s, const node_t *n, part_t *p)
{
    mc_obj_t *o = p->o = s->ui->arc_create(s->content);
    if (o == NULL) return;
    mc_place(s->ui, o, n->x, n->y, n->fw, n->fh);
    for (uint32_t part = 0; part < 2U; ++part) {
        const gm_plugin_lvgl_selector_t which = part == 0U ? GM_PLUGIN_LVGL_SELECTOR_MAIN : GM_PLUGIN_LVGL_SELECTOR_INDICATOR;
        s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_ARC_WIDTH, gm_plugin_lvgl_style_number(10), which);
        s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_ARC_ROUNDED, gm_plugin_lvgl_style_number(1), which);
        s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_ARC_COLOR, gm_plugin_lvgl_style_color((uint8_t)((part == 0U ? MC_LINE : MC_PRIMARY) * 17)), which);
    }
    s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_BG_OPA, gm_plugin_lvgl_style_number(GM_PLUGIN_LVGL_OPA_TRANSPARENT), GM_PLUGIN_LVGL_SELECTOR_KNOB);
    mc_style(s->ui, o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_TRANSPARENT);
    s->ui->arc_set_range(o, 0, 1000); s->ui->arc_set_value(o, (int16_t)mc_get16(n->own));
    if (mc_get16(n->own) == 0U) s->ui->style_set(o, GM_PLUGIN_LVGL_STYLE_ARC_WIDTH, gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_INDICATOR);
}
static asset_t *asset_find(app_t *s, uint32_t id)
{
    for (uint32_t i = 0; i < ASSETS; ++i) if (s->asset[i].data != NULL && s->asset[i].id == id) return &s->asset[i];
    return NULL;
}
static void make_part(app_t *s, uint32_t i)
{
    const node_t *n = &s->node[i]; part_t *p = &s->part[i];
    part_free(s, p); p->x = n->x; p->y = n->y; p->w = n->fw; p->h = n->fh; p->dirty = false;
    if (n->fw < 1 || n->fh < 1) return;
    switch (n->kind) {
    case K_BOX: if (n->own[1] == 0U) break;
        if ((p->o = mc_box(s->ui, s->content, n->x, n->y, n->fw, n->fh, MC_BLACK, n->own[1], 12)) != NULL) mc_style(s->ui, p->o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_TRANSPARENT);
        break;
    case K_TEXT: {
        const uint8_t align = n->own[0] >> 1;
        if ((p->o = mc_label(s->ui, s->content, (n->own[0] & 1U) != 0U, n->own[1], align == 1U ? GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER : align == 2U ? GM_PLUGIN_LVGL_TEXT_ALIGN_RIGHT : GM_PLUGIN_LVGL_TEXT_ALIGN_LEFT)) == NULL) break;
        (void)copy_utf8(s->text, sizeof(s->text), text_bytes(n), text_length(n)); mc_place(s->ui, p->o, n->x, n->y, n->fw, n->fh); s->ui->label_set_text(p->o, s->text);
        break;
    }
    case K_BIG: make_big(s, n, p); break;
    case K_ICON: make_icon(s, n, p); break;
    case K_BAR: {
        const int32_t done = (int32_t)(mc_get16(n->own) * (uint32_t)n->fw / 1000U);
        if ((p->o = group(s, n)) == NULL) break;
        (void)mc_box(s->ui, p->o, 0, 0, n->fw, n->fh, MC_BLACK, MC_LINE, 6);
        if (mc_get16(n->own) != 0U) (void)mc_box(s->ui, p->o, 0, 0, done > n->fh ? done : n->fh, n->fh, MC_PRIMARY, 0, 6);
        break;
    }
    case K_GAUGE: make_gauge(s, n, p); break;
    case K_CHART: make_chart(s, n, p); break;
    case K_RULE: p->o = mc_box(s->ui, s->content, n->x, n->y, n->fw, 2, MC_LINE, 0, 0); break;
    case K_TOGGLE: {
        const bool on = mc_get16(n->own) != 0U; const uint8_t level = on ? MC_PRIMARY : MC_SECONDARY;
        if ((p->o = mc_box(s->ui, s->content, n->x, n->y, n->fw, n->fh, MC_BLACK, level, 14)) != NULL) (void)mc_box(s->ui, p->o, on ? n->fw - 24 : 4, 4, 16, 16, level, 0, 8);
        break;
    }
    case K_IMAGE: {
        const asset_t *a = asset_find(s, mc_get16(n->own));
        if (a != NULL && a->have >= a->h && a->w <= n->fw && a->h <= n->fh) p->o = picture(s, n, a->data, a->w, a->h);
        if (p->o == NULL) p->o = mc_box(s->ui, s->content, n->x, n->y, n->fw, n->fh, MC_BLACK, MC_LINE, 8);
        break;
    }
    default: break;
    }
}

/* Focus and scrolling ------------------------------------------------------------- */
static uint32_t find_action(const app_t *s, uint8_t action)
{
    for (uint32_t i = 0; i < s->count; ++i) if (action != 0U && s->node[i].action == action) return i;
    return MAX_NODES;
}
static void show_focus(app_t *s)
{
    const uint32_t i = find_action(s, s->focused);
    mc_show(s->ui, s->focus, i < MAX_NODES);
    if (i < MAX_NODES) mc_place(s->ui, s->focus, s->node[i].x - 2, s->node[i].y - 2, s->node[i].fw + 4, s->node[i].fh + 4);
}
static int32_t scroll_end(const app_t *s) { return s->height > s->room ? s->height - s->room : 0; }
static void bring_in(app_t *s, uint32_t i)
{
    const int32_t top = s->node[i].y - TOP, bottom = top + s->node[i].fh;
    if (top - 8 < s->target) s->target = top - 8; else if (bottom + 8 > s->target + s->room) s->target = bottom + 8 - s->room;
    s->target = mc_clamp(s->target, 0, scroll_end(s));
}
static void layout(app_t *s)
{
    const layout_t l = {s->ui, s->node, s->text};
    const int32_t w = s->display.width - 2 * MC_MARGIN;
    s->room = s->display.height - TOP - BOTTOM - (s->views > 1U ? DOTS : 0);
    measure(&l, 0, w); s->height = s->node[0].nh > s->room ? s->node[0].nh : s->room;
    place(&l, 0, MC_MARGIN, TOP, w, s->height);
}
static void show_dots(app_t *s)
{
    const uint32_t count = s->views > 1U ? (s->views < MAX_DOTS ? s->views : MAX_DOTS) : 0U;
    for (uint32_t i = 0; i < MAX_DOTS; ++i) {
        const bool here = i == s->index; const int32_t size = here ? 8 : 6;
        mc_show(s->ui, s->dot[i], i < count);
        if (i >= count) continue;
        mc_place(s->ui, s->dot[i], s->display.width / 2 + (int32_t)(2U * i + 1U - count) * 9 - size / 2, s->display.height - 15 - size / 2, size, size);
        mc_shade(s->ui, s->dot[i], GM_PLUGIN_LVGL_STYLE_BG_COLOR, here ? MC_PRIMARY : MC_LINE);
    }
}
static void place_content(app_t *s) { mc_place(s->ui, s->content, 0, -s->scroll, s->display.width, s->height + TOP + BOTTOM); }

/* A new view is built out of sight in a second container and then swapped in, so that
 * nothing flickers and the old view stays until the new one is complete. */
static void drop_parts(app_t *s, part_t *p, mc_obj_t **container)
{
    if (*container != NULL) s->ui->obj_delete(*container); /* first: its objects point at the memory */
    *container = NULL;
    for (uint32_t i = 0; i < MAX_NODES; ++i) { if (p[i].memory != NULL) s->host->free(p[i].memory); p[i].o = NULL; p[i].memory = NULL; }
}
static bool new_container(app_t *s)
{
    s->content = mc_box(s->ui, s->frame, 0, 0, s->display.width, s->display.height, MC_BLACK, 0, 0);
    s->focus = mc_box(s->ui, s->content, 0, 0, 10, 10, MC_BLACK, MC_PRIMARY, 13);
    if (s->focus == NULL) return false;
    mc_style(s->ui, s->focus, GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH, 3); mc_show(s->ui, s->focus, false); mc_show(s->ui, s->content, false);
    return true;
}
static void begin_view(app_t *s)
{
    if (!s->building) { /* otherwise the half-built one is thrown away and the visible one stays */
        drop_parts(s, s->old_part, &s->old);
        part_t *const t = s->part; s->part = s->old_part; s->old_part = t;
        s->old = s->content; s->content = NULL;
    } else drop_parts(s, s->part, &s->content);
    s->building = true; s->patched = false; s->made = 0;
    if (!new_container(s)) s->host->log("source studio: no memory for a view");
    layout(s);
}
static void finish_view(app_t *s)
{
    s->building = false; s->scroll = s->target = 0;
    if (s->focused != 0U && find_action(s, s->focused) < MAX_NODES) { bring_in(s, find_action(s, s->focused)); s->scroll = s->target; }
    else { s->focused = 0; for (uint32_t i = 0; i < s->count; ++i) if (s->node[i].action != 0U && s->node[i].y + s->node[i].fh <= TOP + s->room + 8) { s->focused = s->node[i].action; break; } }
    show_focus(s); place_content(s); mc_show(s->ui, s->hello, false); mc_show(s->ui, s->content, true); show_dots(s);
    drop_parts(s, s->old_part, &s->old);
    s->shown_at = s->host->monotonic_ms(); s->answer = true; s->changed = s->count; ++s->views_seen;
}
static void update_parts(app_t *s)
{
    uint32_t changed = 0;
    layout(s);
    for (uint32_t i = 0; i < s->count; ++i) {
        const node_t *n = &s->node[i]; part_t *p = &s->part[i];
        const bool resized = p->w != n->fw || p->h != n->fh;
        if (!p->dirty && !resized) { if (p->x != n->x || p->y != n->y) { if (p->o != NULL) s->ui->obj_set_pos(p->o, n->x, n->y); p->x = n->x; p->y = n->y; } continue; }
        make_part(s, i); ++changed;
    }
    if (find_action(s, s->focused) == MAX_NODES) s->focused = 0;
    s->target = mc_clamp(s->target, 0, scroll_end(s)); s->scroll = mc_clamp(s->scroll, 0, scroll_end(s));
    show_focus(s); place_content(s);
    s->patched = false; s->answer = true; s->changed = (uint8_t)changed;
}

/* Input --------------------------------------------------------------------------- */
static void leave(app_t *s)
{
    uint8_t m[MC_HEADER];
    send(s, UP_CLOSED, 0, m, sizeof(m)); s->running = false; s->host->app_exit();
}
static void go(app_t *s, bool next)
{
    if (s->views < 2U || (s->flags & FLAG_MODAL) != 0U) return;
    send_byte(s, UP_NAV, next ? 1U : 255U);
}
static void scroll(app_t *s, bool down, uint32_t now)
{
    uint32_t best = MAX_NODES; const uint32_t at = find_action(s, s->focused);
    if (!mc_step(&s->scrolled, now, 90U)) return;
    if (at < MAX_NODES || s->focused == 0U) {
        const uint32_t from = at < MAX_NODES ? at : down ? 0U : s->count;
        if (down) { for (uint32_t i = at < MAX_NODES ? from + 1U : 0U; i < s->count && best == MAX_NODES; ++i) if (s->node[i].action != 0U && s->node[i].action != s->focused) best = i; }
        else for (uint32_t i = from; i-- > 0U && best == MAX_NODES;) if (s->node[i].action != 0U) best = i;
    }
    if (best < MAX_NODES) { /* only when it is at most about half a screen away; otherwise scroll first */
        const int32_t top = s->node[best].y - TOP, end = top + s->node[best].fh;
        if (down ? end <= s->target + s->room + s->room / 2 : top >= s->target - s->room / 2) { s->focused = s->node[best].action; bring_in(s, best); show_focus(s); send_byte(s, UP_FOCUS, s->focused); s->edge_at = now; return; }
    }
    const int32_t wanted = mc_clamp(s->target + (down ? 90 : -90), 0, scroll_end(s));
    if (wanted != s->target) { s->target = wanted; s->edge_at = now; return; }
    /* At the end of the view the ring goes on to the next one, but not with the same swipe. */
    if (now - s->edge_at < 350U) return;
    s->edge_at = now; go(s, down);
}
static void use(app_t *s, mc_input_t in)
{
    const uint32_t now = s->host->monotonic_ms();
    if (in == MC_IN_NONE || !s->running || s_call_ui.active) return;
    if (in == MC_IN_LONG) { leave(s); return; }
    if ((in == MC_IN_BACK || in == MC_IN_DOUBLE || in == MC_IN_MENU || in == MC_IN_PRESS) && (!s->connected || s->revision == 0U || (s->waiting && now - s->asked > SILENCE_MS))) {
        if (in == MC_IN_BACK || s->revision == 0U) { leave(s); return; } /* never depend on the phone for getting out */
    }
    switch (in) {
    case MC_IN_WHEEL_DOWN: case MC_IN_WHEEL_UP: if (!s->building) scroll(s, in == MC_IN_WHEEL_DOWN, now); break;
    case MC_IN_NEXT: case MC_IN_PREVIOUS: if (mc_step(&s->scrolled, now, 200U)) go(s, in == MC_IN_NEXT); break;
    case MC_IN_PRESS:
        if (s->building || s->focused == 0U || ((s->flags & FLAG_GUARD) != 0U && now - s->shown_at < GUARD_MS)) break;
        send_byte(s, UP_ACTION, s->focused); s->waiting = true; s->asked = now;
        break;
    case MC_IN_BACK: case MC_IN_DOUBLE: case MC_IN_MENU: send_byte(s, in == MC_IN_BACK ? UP_BACK : UP_MENU, 0); s->waiting = true; s->asked = now; break;
    default: break;
    }
}
static void on_input(void *context, const gm_plugin_input_event_t *e) { use(context, mc_from_event(e)); }

/* Messages ------------------------------------------------------------------------ */
static void send_info(app_t *s)
{
    static uint8_t m[MC_HEADER + 10U + 190U];
    char one[2] = {0, 0};
    mc_put16(m + 8, s->display.width); mc_put16(m + 10, s->display.height);
    m[12] = s->host->battery_percent != NULL ? s->host->battery_percent() : 255U; m[13] = s->input != NULL ? 1U : 0U;
    for (uint32_t f = 0; f < 2U; ++f) {
        mc_put16(m + 14U + 2U * f, (uint32_t)s->ui->font_get_line_height(mc_font(s->ui, f != 0U)));
        for (uint32_t c = 0; c < 95U; ++c) {
            gm_plugin_lvgl_point_t size = {0, 0};
            one[0] = (char)(32U + c); s->ui->text_get_size(&size, one, mc_font(s->ui, f != 0U), 0, 0, 500, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
            m[18U + f * 95U + c] = (uint8_t)mc_clamp(size.x, 0, 255);
        }
    }
    send(s, UP_INFO, 0, m, sizeof(m));
}
static uint8_t check_view(app_t *s, uint8_t *body, uint32_t size, bool same_shape)
{
    node_t *const next = s->next; const uint32_t count = body[4];
    if (body[0] > 32U || body[1] >= (body[0] != 0U ? body[0] : 1U) || !nodes_read(next, count, body + 5, size - 5U)) return REFUSED_FORMAT;
    if (same_shape) for (uint32_t i = 0; i < count; ++i) if (next[i].kind != s->node[i].kind || next[i].kids != s->node[i].kids) return REFUSED_FORMAT;
    s->next = s->node; s->node = next;
    s->count = (uint8_t)count; s->size = size;
    return 0;
}
static void take_view(app_t *s, const mc_message_t *in)
{
    if (in->size < 5U || in->size > MAX_BODY) { refuse(s, in, REFUSED_FORMAT); return; }
    for (uint32_t i = 0; i < in->size; ++i) s->spare[i] = in->body[i];
    const uint8_t bad = check_view(s, s->spare, in->size, false);
    if (bad != 0U) { refuse(s, in, bad); return; }
    uint8_t *t = s->body; s->body = s->spare; s->spare = t;
    s->views = s->body[0]; s->index = s->body[1]; s->flags = s->body[2]; s->focused = s->body[3]; s->revision = in->sequence; s->arrived = s->host->monotonic_ms(); s->waiting = false;
    begin_view(s);
}
static void take_patch(app_t *s, const mc_message_t *in)
{
    if (in->size < 5U || s->count == 0U) { refuse(s, in, REFUSED_FORMAT); return; }
    if (mc_get32(in->body) != s->revision) { refuse(s, in, REFUSED_BASE); return; }
    /* Copy the nodes one by one, taking the new version where there is one. */
    const uint8_t *p = in->body + 5, *end = in->body + in->size; uint32_t left = in->body[4], used = 5;
    for (uint32_t i = 0; i < 5U; ++i) s->spare[i] = s->body[i];
    for (uint32_t i = 0; i < s->count; ++i) {
        const uint8_t *from = s->node[i].own - NODE_HEAD; uint32_t size = s->node[i].size;
        if (left > 0U && end - p >= 3 && p[0] == i) {
            size = mc_get16(p + 1); from = p + 3;
            if ((uint32_t)(end - from) < size) { refuse(s, in, REFUSED_FORMAT); return; }
            p = from + size; --left; s->part[i].dirty = true;
        }
        if (used + size > MAX_BODY) { refuse(s, in, REFUSED_FORMAT); return; }
        for (uint32_t k = 0; k < size; ++k) s->spare[used + k] = from[k];
        used += size;
    }
    if (left != 0U || p != end) { refuse(s, in, REFUSED_FORMAT); return; }
    const uint8_t bad = check_view(s, s->spare, used, true);
    if (bad != 0U) { refuse(s, in, bad); return; }
    uint8_t *t = s->body; s->body = s->spare; s->spare = t;
    s->revision = in->sequence; s->arrived = s->host->monotonic_ms(); s->waiting = false;
    if (s->building) begin_view(s); else s->patched = true;
}
static void take_asset(app_t *s, const mc_message_t *in)
{
    if (in->size < 9U) { refuse(s, in, REFUSED_FORMAT); return; }
    const uint32_t id = mc_get16(in->body), w = mc_get16(in->body + 2), h = mc_get16(in->body + 4), row = mc_get16(in->body + 6), bytes = 64U + w / 2U * h;
    if (w < 8U || w > STRIP_MAX_WIDTH || (w & 7U) != 0U || h < 2U || h > 350U || row >= h || (row & 31U) != 0U || bytes > ASSET_BYTES) { refuse(s, in, REFUSED_FORMAT); return; }
    asset_t *a = asset_find(s, id);
    if (a != NULL && (a->w != w || a->h != h)) { refuse(s, in, REFUSED_FORMAT); return; }
    if (a == NULL) {
        uint32_t total = bytes; asset_t *free_one = NULL;
        for (uint32_t round = 0; round < 2U && free_one == NULL; ++round) {
            total = bytes;
            for (uint32_t i = 0; i < ASSETS; ++i) if (s->asset[i].data != NULL) total += s->asset[i].bytes;
            for (uint32_t i = 0; i < ASSETS; ++i) if (s->asset[i].data == NULL && total <= 2U * ASSET_BYTES) free_one = &s->asset[i];
            if (free_one != NULL || round != 0U) break;
            for (uint32_t i = 0; i < ASSETS; ++i) { /* pictures of earlier views make room */
                bool needed = false;
                for (uint32_t k = 0; k < s->count; ++k) if (s->node[k].kind == K_IMAGE && mc_get16(s->node[k].own) == s->asset[i].id) needed = true;
                if (needed || s->building || s->asset[i].data == NULL) continue;
                s->host->free(s->asset[i].data); s->asset[i].data = NULL;
            }
        }
        if (free_one == NULL || (free_one->data = picture_memory(s, w, h, MC_PRIMARY)) == NULL) { refuse(s, in, REFUSED_MEMORY); return; }
        a = free_one; a->id = (uint16_t)id; a->w = (uint16_t)w; a->h = (uint16_t)h; a->have = 0; a->bytes = bytes;
        for (uint32_t i = 64; i < bytes; ++i) a->data[i] = 0;
    }
    const uint32_t rows = h - row < 32U ? h - row : 32U;
    if (row != a->have || !strip_decode(s->coder, in->body + 8, in->size - 8U, a->data + 64U + row * w / 2U, w, rows)) { refuse(s, in, REFUSED_FORMAT); return; }
    a->have = (uint16_t)(row + rows);
    if (a->have >= h && !s->building) for (uint32_t i = 0; i < s->count; ++i) if (s->node[i].kind == K_IMAGE && mc_get16(s->node[i].own) == id) { s->part[i].dirty = true; s->patched = true; }
}
static void toast(app_t *s, const uint8_t *text, uint32_t n, uint32_t ms)
{
    const int32_t line = mc_line(s->ui, false), most = s->display.width - 2 * MC_MARGIN - 28; gm_plugin_lvgl_point_t size = {0, 0};
    if (copy_utf8(s->text, sizeof(s->text), text, n) == 0U || ms == 0U) { mc_show(s->ui, s->toast, false); s->toast_until = 0; return; }
    s->ui->text_get_size(&size, s->text, mc_font(s->ui, false), 0, (int16_t)(line - s->ui->font_get_line_height(mc_font(s->ui, false))), (int16_t)most, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    const int32_t w = mc_clamp(size.x + 4, 40, most), h = mc_text(s->ui, s->toast_text, s->text, false, 12, 6, w, 2);
    mc_place(s->ui, s->toast, (s->display.width - w - 28) / 2, s->display.height - h - 28, w + 28, h + 12); mc_show(s->ui, s->toast, true);
    s->toast_until = s->host->monotonic_ms() + (ms < 20000U ? ms : 20000U); if (s->toast_until == 0U) s->toast_until = 1;
}
static void on_message(app_t *s, const uint8_t *data, uint32_t length)
{
    static uint8_t m[MC_HEADER + 2U + MAX_NODES * 8U];
    mc_message_t in; const uint32_t now = s->host->monotonic_ms();
    if (!mc_parse(&in, data, length)) return;
    if (in.op == DOWN_HELLO) { s->epoch = in.epoch; s->connected = true; send_info(s); return; }
    if (in.epoch != s->epoch) return; /* left over from before the phone app was reloaded */
    s->connected = true;
    switch (in.op) {
    case DOWN_VIEW: take_view(s, &in); break;
    case DOWN_PATCH: take_patch(s, &in); break;
    case DOWN_ASSET: take_asset(s, &in); break;
    case DOWN_TOAST: if (in.size >= 2U) { toast(s, in.body + 2, in.size - 2U, mc_get16(in.body)); s->waiting = false; } break;
    case DOWN_PING: mc_put32(m + MC_HEADER, now); send(s, UP_PONG, in.sequence, m, MC_HEADER + 4U); break;
    case DOWN_SINK: if (in.sequence == 0U) s->sunk = 0; s->sunk += length; if (in.sequence == 2U) { mc_put32(m + MC_HEADER, s->sunk); send(s, UP_SINK, 0, m, MC_HEADER + 4U); } break;
    case DOWN_REPORT:
        mc_stats_put(&s->build, m + 8, now); mc_stats_put(&s->patch, m + 24, now); mc_put32(m + 40, mc_largest_block(s->host)); mc_put32(m + 44, s->views_seen);
        send(s, UP_REPORT, in.sequence, m, 48U); mc_stats_reset(&s->build, now); mc_stats_reset(&s->patch, now);
        break;
    case DOWN_LAYOUT:
        mc_put16(m + 8, (uint32_t)s->scroll);
        for (uint32_t i = 0; i < s->count; ++i) { const node_t *n = &s->node[i]; mc_put16(m + 10U + 8U * i, (uint32_t)n->x); mc_put16(m + 12U + 8U * i, (uint32_t)n->y); mc_put16(m + 14U + 8U * i, (uint32_t)n->fw); mc_put16(m + 16U + 8U * i, (uint32_t)n->fh); }
        send(s, UP_LAYOUT, s->revision, m, 10U + 8U * s->count);
        break;
    case DOWN_CLOSE: leave(s); break;
    default: break;
    }
}
static bool on_event(void *context, const gm_plugin_event_t *e)
{
    app_t *s = context;
    if (e == NULL || s->body == NULL) return false;
    if (e->type == GM_PLUGIN_EVENT_BT_MESSAGE) {
        if (e->data.bt.channel != CHANNEL_DOWN) return false;
        on_message(s, e->data.bt.data, e->data.bt.length);
        return true;
    }
    if (e->type == GM_PLUGIN_EVENT_BUTTON) { const mc_input_t in = mc_from_button(e->data.button.button, e->data.button.action); use(s, in); return in != MC_IN_NONE; }
    if (e->type == GM_PLUGIN_EVENT_CONNECTION) {
        static const char away[] = "Phone not connected";
        s->connected = e->data.connection.connected;
        if (s->connected) send_info(s); else toast(s, (const uint8_t *)away, sizeof(away) - 1U, 20000);
        return true;
    }
    return false;
}
static void on_loop(void *context, uint32_t elapsed_ms)
{
    app_t *s = context; const uint32_t now = s->host->monotonic_ms();
    (void)elapsed_ms;
    if (!s->running || s_call_ui.active) return;
    if (s_call_ui.redraw_pending) { s_call_ui.redraw_pending = false; s->ui->obj_invalidate(s->ui->root_get()); }
    if (s->toast_until != 0U && (int32_t)(now - s->toast_until) >= 0) { s->toast_until = 0; mc_show(s->ui, s->toast, false); }
    if (s->building) {
        for (uint32_t k = 0; k < STEP_NODES && s->made < s->count; ++k) make_part(s, s->made++);
        if (s->made == s->count) finish_view(s);
        mc_stats_add(&s->build, now, s->host->monotonic_ms());
    } else if (s->patched) { update_parts(s); mc_stats_add(&s->patch, now, s->host->monotonic_ms()); }
    if (s->scroll != s->target) { const int32_t d = s->target - s->scroll; s->scroll += d > 3 || d < -3 ? d / 2 : d; place_content(s); }
    if (s->answer) {
        uint8_t m[MC_HEADER + 3U]; const uint32_t took = s->host->monotonic_ms() - s->arrived;
        s->answer = false; mc_put16(m + 8, took < 65535U ? took : 65535U); m[10] = s->changed; send(s, UP_SHOWN, s->revision, m, sizeof(m));
    }
}

/* Life ---------------------------------------------------------------------------- */
static bool build_ui(app_t *s)
{
    const int32_t w = s->display.width, h = s->display.height; mc_obj_t *root = s->ui->root_get(), *o;
    if (root == NULL) return false;
    s->ui->obj_clean(root);
    s->frame = mc_box(s->ui, root, 0, 0, w, h, MC_BLACK, 0, 0);
    s->hello = mc_box(s->ui, s->frame, 0, 0, w, h, MC_BLACK, 0, 0);
    if ((o = mc_label(s->ui, s->hello, true, MC_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER)) == NULL) return false;
    (void)mc_text(s->ui, o, "Source Studio", true, MC_MARGIN, 110, w - 2 * MC_MARGIN, 1);
    if ((o = mc_label(s->ui, s->hello, false, MC_SECONDARY, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER)) == NULL) return false;
    (void)mc_text(s->ui, o, "Start Source Studio on your phone", false, MC_MARGIN, 168, w - 2 * MC_MARGIN, 2);
    for (uint32_t i = 0; i < MAX_DOTS; ++i) { if ((s->dot[i] = mc_box(s->ui, root, 0, 0, 6, 6, MC_LINE, 0, 4)) == NULL) return false; mc_show(s->ui, s->dot[i], false); }
    s->toast = mc_box(s->ui, root, 0, 0, 100, 50, MC_BLACK, MC_SECONDARY, 12);
    s->toast_text = mc_label(s->ui, s->toast, false, MC_PRIMARY, GM_PLUGIN_LVGL_TEXT_ALIGN_CENTER);
    mc_show(s->ui, s->toast, false);
    return s->toast_text != NULL && mc_window(s->ui, root, w, h) != NULL;
}
static void on_stop(void *context)
{
    app_t *s = context; const gm_plugin_host_api_t *h = s->host;
    if (s->body == NULL && s->spare == NULL && s->coder == NULL) return;
    s->running = false; mc_listen(s->input, false, &s->listening, on_input, s); example_call_ui_stop(&s_call_ui);
    /* Objects first: they still point at the memory. */
    mc_obj_t *root = s->ui->root_get();
    if (root != NULL) s->ui->obj_clean(root);
    s->content = s->old = NULL; drop_parts(s, s->part, &s->content); drop_parts(s, s->old_part, &s->old);
    for (uint32_t i = 0; i < ASSETS; ++i) { if (s->asset[i].data != NULL) h->free(s->asset[i].data); s->asset[i].data = NULL; }
    if (s->body != NULL) h->free(s->body);
    if (s->spare != NULL) h->free(s->spare);
    if (s->coder != NULL) h->free(s->coder);
    s->body = s->spare = NULL; s->coder = NULL;
}
static gm_plugin_result_t on_start(void *context)
{
    app_t *s = context;
    if (s->host->display_get_info(&s->display) != GM_PLUGIN_OK || s->display.width != 600U || s->display.height < 300U || s->display.height > 400U) return GM_PLUGIN_ENOTSUP;
    const gm_plugin_result_t result = example_call_ui_start(&s_call_ui);
    if (result != GM_PLUGIN_OK) return result;
    const uint32_t now = s->host->monotonic_ms();
    s->node = s->nodes[0]; s->next = s->nodes[1]; s->part = s->parts[0]; s->old_part = s->parts[1];
    s->content = s->old = s->focus = NULL; s->count = s->views = s->index = s->flags = s->focused = 0; s->epoch = 0; s->revision = s->views_seen = s->toast_until = 0; s->scroll = s->target = 0;
    s->building = s->answer = s->waiting = s->patched = false; s->connected = true; s->scrolled = s->edge_at = now - 1000U; mc_stats_reset(&s->build, now); mc_stats_reset(&s->patch, now);
    s->body = s->host->alloc(MAX_BODY); s->spare = s->host->alloc(MAX_BODY); s->coder = s->host->alloc(sizeof(strip_t));
    if (s->body == NULL || s->spare == NULL || s->coder == NULL || !build_ui(s)) { if (s->body == NULL && s->spare == NULL && s->coder == NULL) example_call_ui_stop(&s_call_ui); on_stop(s); return GM_PLUGIN_ENOMEM; }
    mc_listen(s->input, true, &s->listening, on_input, s);
    s->running = true; send_info(s);
    return GM_PLUGIN_OK;
}
static void on_suspend(void *context) { app_t *s = context; s->running = s->listening = false; }
static void on_resume(void *context)
{
    app_t *s = context;
    if (s->body == NULL) return;
    mc_listen(s->input, true, &s->listening, on_input, s); s->running = true; s->ui->obj_invalidate(s->ui->root_get()); send_info(s);
}
gm_plugin_result_t gm_plugin_entry(const gm_plugin_host_api_t *host, gm_plugin_descriptor_t *plugin)
{
    const gm_plugin_capabilities_t required = GM_PLUGIN_CAP_BLUETOOTH | GM_PLUGIN_CAP_BUTTON;
    if (host == NULL || plugin == NULL || host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE || plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->abi_version, GM_PLUGIN_ABI_MIN_VERSION) || (host->capabilities & required) != required ||
        host->log == NULL || host->monotonic_ms == NULL || host->alloc == NULL || host->free == NULL || host->display_get_info == NULL || host->bt_send == NULL ||
        host->app_exit == NULL || host->graphics.lvgl == NULL || host->extension_get == NULL) return GM_PLUGIN_ENOTSUP;
    if (host->graphics.lvgl->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE || !GM_PLUGIN_VERSION_COMPATIBLE(host->graphics.lvgl->api_version, GM_PLUGIN_LVGL_API_MIN_VERSION)) return GM_PLUGIN_EVERSION;
    app.host = host; app.ui = host->graphics.lvgl; s_call_ui.host = host;
    (void)gm_plugin_input_get(host, &app.input);
    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION; plugin->context = &app;
    plugin->on_start = on_start; plugin->on_stop = on_stop; plugin->on_suspend = on_suspend; plugin->on_resume = on_resume;
    plugin->on_loop = on_loop; plugin->on_event = on_event;
    return GM_PLUGIN_OK;
}
