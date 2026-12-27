/* Boxes and labels in the MemoMind look, on the Host's LVGL table. Black is
 * see-through, so nothing here paints a background unless asked to. */
#ifndef MC_UI_H
#define MC_UI_H
#include "gm_plugin_lvgl_api.h"
#include <stdbool.h>
#include <stdint.h>
/* The five brightness levels of the interface, out of 0 to 15. */
enum { MC_BLACK = 0, MC_FILL = 1, MC_LINE = 4, MC_SECONDARY = 10, MC_PRIMARY = 15 };
#define MC_MARGIN 20
#define MC_EDGE_ROUND 14

typedef gm_plugin_lvgl_obj_t mc_obj_t;
typedef const gm_plugin_lvgl_api_t mc_ui_t;

static inline void mc_style(mc_ui_t *ui, mc_obj_t *o, gm_plugin_lvgl_style_prop_t key, int32_t value)
{
    ui->style_set(o, key, gm_plugin_lvgl_style_number(value), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}
static inline void mc_shade(mc_ui_t *ui, mc_obj_t *o, gm_plugin_lvgl_style_prop_t key, uint8_t level)
{
    ui->style_set(o, key, gm_plugin_lvgl_style_color((uint8_t)(level * 17U)), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}
static inline void mc_show(mc_ui_t *ui, mc_obj_t *o, bool visible)
{
    if (o == NULL) return;
    if (visible) ui->obj_clear_flag(o, GM_PLUGIN_LVGL_FLAG_HIDDEN); else ui->obj_add_flag(o, GM_PLUGIN_LVGL_FLAG_HIDDEN);
}
static inline void mc_place(mc_ui_t *ui, mc_obj_t *o, int32_t x, int32_t y, int32_t w, int32_t h)
{
    ui->obj_set_pos(o, (int16_t)x, (int16_t)y);
    ui->obj_set_size(o, (int16_t)(w < 1 ? 1 : w), (int16_t)(h < 1 ? 1 : h));
}
/* border 0: no border. NULL if parent is NULL or there is no memory. */
static inline mc_obj_t *mc_box(mc_ui_t *ui, mc_obj_t *parent, int32_t x, int32_t y, int32_t w, int32_t h, uint8_t fill, uint8_t border, int32_t radius)
{
    static const uint8_t padding[] = {GM_PLUGIN_LVGL_STYLE_PAD_TOP, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM, GM_PLUGIN_LVGL_STYLE_PAD_LEFT, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT};
    mc_obj_t *o = parent != NULL ? ui->obj_create(parent) : NULL;
    if (o == NULL) return NULL;
    mc_place(ui, o, x, y, w, h);
    for (uint32_t i = 0; i < sizeof(padding); ++i) mc_style(ui, o, padding[i], 0);
    mc_shade(ui, o, GM_PLUGIN_LVGL_STYLE_BG_COLOR, fill);
    mc_style(ui, o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_COVER);
    mc_shade(ui, o, GM_PLUGIN_LVGL_STYLE_BORDER_COLOR, border);
    mc_style(ui, o, GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH, border != 0U ? 2 : 0);
    mc_style(ui, o, GM_PLUGIN_LVGL_STYLE_RADIUS, radius);
    ui->obj_clear_flag(o, GM_PLUGIN_LVGL_FLAG_SCROLLABLE);
    return o;
}
/* The outline that shows where the window is. Create it last, so that it stays on top;
 * for pages painted straight into the framebuffer also use mc_window_edge (mc_draw.h). */
static inline mc_obj_t *mc_window(mc_ui_t *ui, mc_obj_t *root, int32_t w, int32_t h)
{
    mc_obj_t *o = mc_box(ui, root, 0, 0, w, h, MC_BLACK, MC_SECONDARY, MC_EDGE_ROUND);
    if (o != NULL) mc_style(ui, o, GM_PLUGIN_LVGL_STYLE_BG_OPA, GM_PLUGIN_LVGL_OPA_TRANSPARENT);
    return o;
}
static inline const gm_plugin_lvgl_font_t *mc_font(mc_ui_t *ui, bool large) { return large ? ui->font_large : ui->font_default; }
/* 150% of the nominal 23 and 29 pixel sizes, or the font's own line if that is taller. */
static inline int32_t mc_line(mc_ui_t *ui, bool large)
{
    const int32_t wanted = large ? 44 : 35, natural = ui->font_get_line_height(mc_font(ui, large));
    return natural > wanted ? natural : wanted;
}
static inline mc_obj_t *mc_label(mc_ui_t *ui, mc_obj_t *parent, bool large, uint8_t level, uint8_t align)
{
    mc_obj_t *o = parent != NULL ? ui->label_create(parent) : NULL;
    gm_plugin_lvgl_style_value_t font = {0};
    if (o == NULL) return NULL;
    font.ptr = mc_font(ui, large);
    ui->style_set(o, GM_PLUGIN_LVGL_STYLE_TEXT_FONT, font, GM_PLUGIN_LVGL_SELECTOR_MAIN);
    mc_style(ui, o, GM_PLUGIN_LVGL_STYLE_TEXT_LINE_SPACE, mc_line(ui, large) - ui->font_get_line_height(mc_font(ui, large)));
    mc_shade(ui, o, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR, level);
    mc_style(ui, o, GM_PLUGIN_LVGL_STYLE_TEXT_ALIGN, align);
    ui->label_set_long_mode(o, GM_PLUGIN_LVGL_LABEL_DOT);
    ui->label_set_text(o, "");
    return o;
}
/* Measures with the Host's font, limits the lines and returns the height used. The label
 * must have been made with the same `large`. An empty text hides it. */
static inline int32_t mc_text(mc_ui_t *ui, mc_obj_t *o, const char *text, bool large, int32_t x, int32_t y, int32_t w, int32_t max_lines)
{
    const int32_t natural = ui->font_get_line_height(mc_font(ui, large)), line = mc_line(ui, large);
    gm_plugin_lvgl_point_t size = {0, 0};
    if (o == NULL) return 0;
    mc_show(ui, o, text[0] != 0);
    if (text[0] == 0) return 0;
    ui->text_get_size(&size, text, mc_font(ui, large), 0, (int16_t)(line - natural), (int16_t)w, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
    int32_t lines = (size.y + line - natural + line - 1) / line;
    if (lines < 1) lines = 1;
    if (lines > max_lines) lines = max_lines;
    mc_place(ui, o, x, y, w, lines * line - (line - natural));
    ui->label_set_text(o, text);
    return lines * line;
}
#endif
