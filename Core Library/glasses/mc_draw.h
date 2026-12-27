/* Painting straight into the 4-bit framebuffer: two pixels per byte, even x in the high
 * half. Do not paint while a call or another system screen is active. */
#ifndef MC_DRAW_H
#define MC_DRAW_H
#include "gm_plugin.h"
#include "mc_ui.h"

/* Fills one display row; row points at x = 0. */
typedef void (*mc_row_fn)(void *context, uint8_t *row, uint32_t y);
/* Draws over the finished rows of one slice, with mc_dot and the functions below. */
typedef void (*mc_over_fn)(void *context, const gm_plugin_framebuffer_surface_t *f);

/* Paints rows from..to. The Host hands out the display in slices of its own choice. False if
 * it refused: keep the damage and try again in a later loop. over may be NULL. */
static inline bool mc_paint(const gm_plugin_host_api_t *host, uint32_t width, uint32_t from, uint32_t to, mc_row_fn fill, mc_over_fn over, void *context)
{
    uint32_t y = from;
    while (y < to) {
        gm_plugin_framebuffer_surface_t f;
        if (host->graphics.framebuffer.lock((uint16_t)y, &f) != GM_PLUGIN_OK) return false;
        uint32_t end = (uint32_t)f.y + f.height;
        if (end > to) end = to;
        if (f.pixels == NULL || f.y > y || end <= y || f.width < width || f.stride < (width + 1U) / 2U) {
            (void)host->graphics.framebuffer.unlock(NULL, false);
            return false;
        }
        const gm_plugin_rect_t dirty = {.x = 0, .y = (int16_t)y, .width = (uint16_t)width, .height = (uint16_t)(end - y)};
        for (; y < end; ++y) fill(context, f.pixels + (y - f.y) * f.stride, y);
        if (over != NULL) over(context, &f);
        if (host->graphics.framebuffer.unlock(&dirty, end >= to) != GM_PLUGIN_OK) return false;
    }
    return true;
}

/* One pixel; outside the slice nothing happens. */
static inline void mc_dot(const gm_plugin_framebuffer_surface_t *f, int32_t x, int32_t y, uint8_t level)
{
    if (x < 0 || x >= (int32_t)f->width || y < (int32_t)f->y || y >= (int32_t)f->y + (int32_t)f->height) return;
    uint8_t *p = f->pixels + ((uint32_t)y - f->y) * f->stride + ((uint32_t)x >> 1);
    *p = (x & 1) != 0 ? (uint8_t)((*p & 0xF0U) | level) : (uint8_t)((*p & 0x0FU) | level << 4);
}

/* Marks a chosen place: a bright line with a dark one on each side, visible on any page. */
static inline void mc_focus(const gm_plugin_framebuffer_surface_t *f, int32_t x, int32_t y, int32_t w, int32_t h)
{
    for (int32_t t = 0; t < 4; ++t) {
        const uint8_t level = t == 0 || t == 3 ? MC_BLACK : MC_PRIMARY;
        const int32_t x0 = x - 4 + t, y0 = y - 4 + t, x1 = x + w + 3 - t, y1 = y + h + 3 - t;
        for (int32_t i = x0; i <= x1; ++i) { mc_dot(f, i, y0, level); mc_dot(f, i, y1, level); }
        for (int32_t i = y0; i <= y1; ++i) { mc_dot(f, x0, i, level); mc_dot(f, x1, i, level); }
    }
}

/* A round pointer, 15 pixels across. */
static inline void mc_pointer(const gm_plugin_framebuffer_surface_t *f, int32_t cx, int32_t cy)
{
    for (int32_t dy = -7; dy <= 7; ++dy) for (int32_t dx = -7; dx <= 7; ++dx) {
        const int32_t d = dx * dx + dy * dy;
        if (d <= 50) mc_dot(f, cx + dx, cy + dy, d > 36 || d < 16 ? MC_BLACK : MC_PRIMARY);
    }
}

/* The same outline as mc_window in mc_ui.h. */
static inline void mc_window_edge(const gm_plugin_framebuffer_surface_t *f, int32_t w, int32_t h)
{
    const int32_t r = MC_EDGE_ROUND, first = f->y, last = (int32_t)f->y + (int32_t)f->height;
    for (int32_t y = first; y < last && y < h; ++y) {
        const int32_t down = y < h - 1 - y ? y : h - 1 - y;
        if (down < 2) for (int32_t x = r; x < w - r; ++x) mc_dot(f, x, y, MC_SECONDARY);
        if (down >= r) { for (int32_t x = 0; x < 2; ++x) { mc_dot(f, x, y, MC_SECONDARY); mc_dot(f, w - 1 - x, y, MC_SECONDARY); } continue; }
        for (int32_t x = 0; x < r; ++x) {
            const int32_t a = 2 * (r - x) - 1, b = 2 * (r - down) - 1, d = a * a + b * b;
            if (d < 4 * (r - 2) * (r - 2)) continue;
            const uint8_t level = d <= 4 * r * r ? MC_SECONDARY : MC_BLACK;
            mc_dot(f, x, y, level); mc_dot(f, w - 1 - x, y, level);
        }
    }
}
#endif
