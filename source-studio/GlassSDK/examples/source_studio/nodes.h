/* The tree of a view: reading it from bytes without trusting them, and the layout. The phone
 * does the same layout for its preview (runtime/layout.js); a test compares the two. */
#ifndef SOURCE_NODES_H
#define SOURCE_NODES_H
#include "core/mc_bytes.h"
#include "core/mc_ui.h"
#include "big_digits.h"
#include "icons.h"
#include "protocol.h"
typedef struct {
    const uint8_t *own;          /* the fields of this kind, inside the body */
    uint16_t own_size, size;     /* size: with the common part */
    uint8_t kind, kids, grow, action, end; /* end: index after the last descendant */
    int16_t w, h, nw, nh, x, y, fw, fh;
} node_t;
#define NODE_HEAD 8U
static inline uint32_t text_length(const node_t *n) { return n->kind == K_TEXT ? mc_get16(n->own + 3) : n->kind == K_BIG ? n->own[1] : 0U; }
static inline const uint8_t *text_bytes(const node_t *n) { return n->own + (n->kind == K_TEXT ? 5 : 2); }

/* Like mc_copy_text, but also leaves out bytes that are not proper UTF-8. */
static uint32_t copy_utf8(char *to, uint32_t room, const uint8_t *from, uint32_t n)
{
    uint32_t used = 0;
    for (uint32_t i = 0; i < n;) {
        const uint8_t c = from[i]; uint32_t more = c < 0x80U ? 0U : c >= 0xC2U && c < 0xE0U ? 1U : c >= 0xE0U && c < 0xF0U ? 2U : c >= 0xF0U && c < 0xF5U ? 3U : 9U, k = 1;
        while (k <= more && i + k < n && (from[i + k] & 0xC0U) == 0x80U) ++k;
        if (more == 9U || k <= more || (c < 32U && c != '\n')) { ++i; continue; }
        if (used + more + 2U > room) break;
        for (k = 0; k <= more; ++k) to[used++] = (char)from[i + k];
        i += more + 1U;
    }
    to[used] = 0;
    return used;
}
/* Reads one node from at most room bytes. Returns its size or 0. */
static uint32_t node_read(node_t *n, const uint8_t *p, uint32_t room)
{
    static const uint8_t fixed[] = {0, 5, 5, 2, 3, 2, 2, 3, 0, 0, 2, 2};
    if (room < NODE_HEAD || p[0] < K_BOX || p[0] > K_TOGGLE || room < NODE_HEAD + fixed[p[0]]) return 0;
    uint32_t own = fixed[p[0]];
    const uint8_t *q = p + NODE_HEAD;
    n->kind = p[0]; n->kids = p[1]; n->grow = p[2]; n->action = p[3];
    n->w = (int16_t)mc_get16(p + 4); n->h = (int16_t)mc_get16(p + 6);
    if (n->kids > MAX_CHILDREN || (n->kind != K_BOX && n->kids != 0U) || n->w < -100 || n->w > 600 || n->h < -100 || n->h > 600) return 0;
    switch (n->kind) {
    case K_BOX: if ((q[0] & 3U) > 2U || (q[0] & 0xC0U) != 0U || q[1] > 15U || q[2] > 200U || q[3] > 200U || q[4] > 200U) return 0; break;
    case K_TEXT: if ((q[0] >> 1) > 2U || q[1] > 15U || q[2] < 1U || q[2] > 12U || mc_get16(q + 3) > 600U) return 0; own += mc_get16(q + 3); break;
    case K_BIG: if (q[0] > 15U || q[1] > 18U || n->h < 20 || n->h > 200) return 0; own += q[1]; break;
    case K_ICON: if (q[0] >= ICON_COUNT || q[1] > 1U || q[2] > 15U) return 0; break;
    case K_BAR: if (mc_get16(q) > 1000U || n->h < 4) return 0; break;
    case K_GAUGE: if (mc_get16(q) > 1000U || n->w < 40 || n->h != n->w) return 0; break;
    case K_TOGGLE: if (mc_get16(q) > 1U || n->w < 30 || n->h < 20) return 0; break;
    case K_CHART: if (q[0] > 2U || q[2] < 1U || q[2] > (q[0] == 1U ? 32U : 96U) || n->h < 10) return 0; own += q[2]; break;
    case K_IMAGE: if (n->h < 2) return 0; break;
    default: break;
    }
    if (room < NODE_HEAD + own) return 0;
    n->own = q; n->own_size = (uint16_t)own; n->size = (uint16_t)(NODE_HEAD + own);
    return n->size;
}
/* Reads count nodes that must fill the bytes exactly and form one tree. */
static bool nodes_read(node_t *nodes, uint32_t count, const uint8_t *p, uint32_t size)
{
    uint8_t open[MAX_DEPTH], left[MAX_DEPTH];
    uint32_t depth = 0, at = 0;
    if (count < 1U || count > MAX_NODES) return false;
    for (uint32_t i = 0; i < count; ++i) {
        const uint32_t used = node_read(&nodes[i], p + at, size - at);
        if (used == 0U || (i != 0U && depth == 0U)) return false;
        at += used; nodes[i].end = (uint8_t)(i + 1U);
        if (nodes[i].kids != 0U) {
            if (depth == MAX_DEPTH) return false;
            open[depth] = (uint8_t)i; left[depth++] = nodes[i].kids;
            continue;
        }
        while (depth > 0U && --left[depth - 1U] == 0U) nodes[open[--depth]].end = (uint8_t)(i + 1U);
    }
    return depth == 0U && at == size;
}

static inline int32_t big_width(uint32_t c, int32_t h) { return h * ((c >= '0' && c <= '9') || c == '+' ? 60 : c == '%' ? 80 : c == '-' || c == '/' || c == BIG_DEGREE ? 44 : 26) / 100; }
/* Next character of a big number; only the degree sign has two bytes. */
static inline uint32_t big_next(const uint8_t **p, const uint8_t *end)
{
    uint32_t c = *(*p)++;
    if (c == 0xC2U && *p < end) c = *(*p)++;
    return c;
}
typedef struct { mc_ui_t *ui; node_t *n; char *scratch; } layout_t; /* scratch: 608 bytes */

static void measure_text(const layout_t *l, node_t *t, int32_t room)
{
    const bool large = (t->own[0] & 1U) != 0U;
    const int32_t line = mc_line(l->ui, large), natural = l->ui->font_get_line_height(mc_font(l->ui, large));
    gm_plugin_lvgl_point_t size = {0, 0};
    (void)copy_utf8(l->scratch, 608, text_bytes(t), text_length(t));
    l->ui->text_get_size(&size, l->scratch, mc_font(l->ui, large), 0, (int16_t)(line - natural), (int16_t)room, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    int32_t lines = (size.y + line - natural + line - 1) / line;
    lines = mc_clamp(lines, 1, t->own[2]);
    t->nw = (int16_t)(size.x + 2 < room ? size.x + 2 : room); t->nh = (int16_t)(lines * line - (line - natural));
}
static void measure(const layout_t *l, uint32_t i, int32_t max)
{
    node_t *t = &l->n[i];
    const int32_t want = t->w > 0 ? (t->w < max ? t->w : max) : t->w < 0 ? max * -t->w / 100 : 0, room = want != 0 ? want : max;
    int32_t w = 0, h = t->h;
    switch (t->kind) {
    case K_TEXT: measure_text(l, t, room); w = t->nw; h = t->nh; break;
    case K_BIG: for (const uint8_t *p = text_bytes(t), *e = p + text_length(t); p < e;) w += big_width(big_next(&p, e), t->h); break;
    case K_ICON: w = h = t->own[1] != 0U ? 56 : 28; break;
    case K_BAR: case K_RULE: case K_CHART: w = room; break;
    case K_SPACE: w = t->w; break;
    case K_GAUGE: case K_TOGGLE: case K_IMAGE: w = room; break;
    default: {
        const uint8_t dir = t->own[0] & 3U, justify = t->own[0] >> 4;
        const int32_t edge = t->own[1] != 0U ? 2 : 0, gap = t->own[2], px = 2 * (t->own[3] + edge), inner = room - px > 1 ? room - px : 1;
        h = 0;
        if (dir == 1U) {
            const int32_t gaps = t->kids != 0U ? gap * (t->kids - 1) : 0;
            int32_t left = inner - gaps, weight = 0;
            for (uint32_t c = i + 1U; c < t->end; c = l->n[c].end) {
                if (l->n[c].grow != 0U) { weight += l->n[c].grow; continue; }
                measure(l, c, l->n[c].w < 0 ? inner : left > 1 ? left : 1); left -= l->n[c].nw; w += l->n[c].nw;
            }
            if (left < 0) left = 0;
            for (uint32_t c = i + 1U; c < t->end; c = l->n[c].end) {
                if (l->n[c].grow != 0U) {
                    const int32_t share = left * l->n[c].grow / weight;
                    left -= share; weight -= l->n[c].grow; measure(l, c, share > 1 ? share : 1); l->n[c].nw = (int16_t)share; w += share;
                }
                if (l->n[c].nh > h) h = l->n[c].nh;
            }
            w += gaps;
            if (justify == 3U && t->kids > 1U) w = inner;
        } else {
            for (uint32_t c = i + 1U; c < t->end; c = l->n[c].end) {
                measure(l, c, inner);
                if (l->n[c].nw > w) w = l->n[c].nw;
                if (dir == 2U) { if (l->n[c].nh > h) h = l->n[c].nh; } else h += l->n[c].nh;
            }
            if (dir == 0U && t->kids != 0U) h += gap * (t->kids - 1);
        }
        w += px; h += 2 * (t->own[4] + edge);
        if (t->h > 0) h = t->h;
        break;
    }
    }
    t->nw = (int16_t)(want != 0 ? want : w < max ? w : max); t->nh = (int16_t)mc_clamp(h, 0, 30000);
}
static inline int32_t shift(uint32_t mode, int32_t space) { return mode == 1U ? (space >= 0 ? space / 2 : -((1 - space) / 2)) : mode == 2U ? space : 0; }
static inline int32_t least(int32_t a, int32_t b) { return a < b ? a : b; }
static void place(const layout_t *l, uint32_t i, int32_t x, int32_t y, int32_t w, int32_t h)
{
    node_t *t = &l->n[i];
    t->x = (int16_t)x; t->y = (int16_t)y; t->fw = (int16_t)w; t->fh = (int16_t)h;
    if (t->kids == 0U) return;
    const uint32_t dir = t->own[0] & 3U, align = t->own[0] >> 2 & 3U, justify = t->own[0] >> 4;
    const int32_t edge = t->own[1] != 0U ? 2 : 0, ix = x + t->own[3] + edge, iy = y + t->own[4] + edge, iw = w - 2 * (t->own[3] + edge), ih = h - 2 * (t->own[4] + edge);
    if (dir == 2U) {
        for (uint32_t c = i + 1U; c < t->end; c = l->n[c].end) {
            const int32_t kw = align == 3U ? iw : least(l->n[c].nw, iw), kh = least(l->n[c].nh, ih);
            place(l, c, ix + shift(align, iw - kw), iy + shift(justify, ih - kh), kw, kh);
        }
        return;
    }
    const bool row = dir == 1U;
    int32_t gap = t->own[2], total = gap * (t->kids - 1), weight = 0, at = row ? ix : iy;
    for (uint32_t c = i + 1U; c < t->end; c = l->n[c].end) { total += row ? l->n[c].nw : l->n[c].nh; if (!row) weight += l->n[c].grow; }
    int32_t extra = (row ? iw : ih) - total;
    if (extra < 0) extra = 0;
    if (weight == 0) { if (justify == 3U && t->kids > 1U) gap += extra / (t->kids - 1); else at += shift(justify, extra); }
    for (uint32_t c = i + 1U; c < t->end; c = l->n[c].end) {
        const node_t *k = &l->n[c];
        int32_t main = row ? k->nw : k->nh;
        if (weight != 0 && k->grow != 0U) { const int32_t share = extra * k->grow / weight; extra -= share; weight -= k->grow; main += share; }
        if (row) { const int32_t kh = align == 3U ? ih : least(k->nh, ih); place(l, c, at, iy + shift(align, ih - kh), main, kh); }
        else { const int32_t kw = align == 3U || k->kind == K_CHART ? iw : least(k->nw, iw); place(l, c, ix + shift(align, iw - kw), at, kw, main); }
        at += main + gap;
    }
}
#endif
