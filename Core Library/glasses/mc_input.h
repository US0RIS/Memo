/* Turns everything a person can do - glasses button, ring, Bluetooth remote or keyboard,
 * head gestures - into one short list of inputs. What an input does is up to the app; it must
 * always leave one that closes it. Which gesture a real ring sends is not confirmed yet. */
#ifndef MC_INPUT_H
#define MC_INPUT_H
#include "gm_plugin.h"
#include "gm_plugin_input.h"
#include "mc_bytes.h"

typedef enum { MC_IN_NONE, MC_IN_WHEEL_DOWN, MC_IN_WHEEL_UP, MC_IN_PRESS, MC_IN_DOUBLE, MC_IN_TRIPLE, MC_IN_LONG, MC_IN_BACK, MC_IN_MENU, MC_IN_NEXT, MC_IN_PREVIOUS,
    MC_IN_VOLUME_UP, MC_IN_VOLUME_DOWN, MC_IN_HEAD_LEFT, MC_IN_HEAD_RIGHT, MC_IN_NOD, MC_IN_COUNT } mc_input_t;

/* The glasses' own button, and accessories that the Host reports as buttons. */
static inline mc_input_t mc_from_button(uint16_t button, uint16_t action)
{
    if (button == GM_PLUGIN_BUTTON_PRIMARY) switch (action) {
        case GM_PLUGIN_BUTTON_ACTION_SINGLE: return MC_IN_PRESS;
        case GM_PLUGIN_BUTTON_ACTION_DOUBLE: return MC_IN_DOUBLE;
        case GM_PLUGIN_BUTTON_ACTION_TRIPLE: return MC_IN_TRIPLE; /* needs recent firmware */
        case GM_PLUGIN_BUTTON_ACTION_LONG: case GM_PLUGIN_BUTTON_ACTION_VERY_LONG: return MC_IN_LONG;
        default: return MC_IN_NONE;
    }
    if (action != GM_PLUGIN_BUTTON_ACTION_TRIGGER) return MC_IN_NONE;
    switch (button) {
    case GM_PLUGIN_BUTTON_DOWN: case GM_PLUGIN_BUTTON_SCROLL_DOWN: return MC_IN_WHEEL_DOWN;
    case GM_PLUGIN_BUTTON_UP: case GM_PLUGIN_BUTTON_SCROLL_UP: return MC_IN_WHEEL_UP;
    case GM_PLUGIN_BUTTON_RIGHT: case GM_PLUGIN_BUTTON_PAGE_DOWN: return MC_IN_NEXT;
    case GM_PLUGIN_BUTTON_LEFT: case GM_PLUGIN_BUTTON_PAGE_UP: return MC_IN_PREVIOUS;
    case GM_PLUGIN_BUTTON_BACK: return MC_IN_BACK;
    case GM_PLUGIN_BUTTON_HOME: return MC_IN_LONG;
    default: return MC_IN_NONE;
    }
}

/* Rings and remotes through the input extension. */
static inline mc_input_t mc_from_event(const gm_plugin_input_event_t *e)
{
    if (e == NULL || e->struct_size < sizeof(*e)) return MC_IN_NONE;
    if (gm_plugin_input_event_class(e) == GM_PLUGIN_INPUT_CLASS_REL) /* an air mouse also moves X and Y: only its wheel counts */
        return e->axis != GM_PLUGIN_INPUT_AXIS_WHEEL || e->value == 0 ? MC_IN_NONE : e->value < 0 ? MC_IN_WHEEL_DOWN : MC_IN_WHEEL_UP;
    if (e->phase != GM_PLUGIN_INPUT_PHASE_DOWN) return MC_IN_NONE;
    switch (e->key) {
    case GM_PLUGIN_INPUT_KEY_DOWN: case GM_PLUGIN_INPUT_KEY_SCROLL_DOWN: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_UP: return MC_IN_WHEEL_DOWN;
    case GM_PLUGIN_INPUT_KEY_UP: case GM_PLUGIN_INPUT_KEY_SCROLL_UP: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_DOWN: return MC_IN_WHEEL_UP;
    case GM_PLUGIN_INPUT_KEY_RIGHT: case GM_PLUGIN_INPUT_KEY_PAGE_DOWN: case GM_PLUGIN_INPUT_KEY_NEXT: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_LEFT: return MC_IN_NEXT;
    case GM_PLUGIN_INPUT_KEY_LEFT: case GM_PLUGIN_INPUT_KEY_PAGE_UP: case GM_PLUGIN_INPUT_KEY_PREV: case GM_PLUGIN_INPUT_KEY_TOUCH_SWIPE_RIGHT: return MC_IN_PREVIOUS;
    case GM_PLUGIN_INPUT_KEY_SELECT: case GM_PLUGIN_INPUT_KEY_PLAY_PAUSE: case GM_PLUGIN_INPUT_KEY_MOUSE_LEFT: case GM_PLUGIN_INPUT_KEY_TOUCH_TAP: case GM_PLUGIN_INPUT_KEY_GAMEPAD_A: return MC_IN_PRESS;
    case GM_PLUGIN_INPUT_KEY_DOUBLE: case GM_PLUGIN_INPUT_KEY_TOUCH_DOUBLE_TAP: return MC_IN_DOUBLE;
    case GM_PLUGIN_INPUT_KEY_BACK: case GM_PLUGIN_INPUT_KEY_MOUSE_RIGHT: case GM_PLUGIN_INPUT_KEY_GAMEPAD_B: return MC_IN_BACK;
    case GM_PLUGIN_INPUT_KEY_MENU: case GM_PLUGIN_INPUT_KEY_LONG: case GM_PLUGIN_INPUT_KEY_TOUCH_LONG_PRESS: return MC_IN_MENU;
    case GM_PLUGIN_INPUT_KEY_HOME: return MC_IN_LONG;
    case GM_PLUGIN_INPUT_KEY_VOL_UP: return MC_IN_VOLUME_UP;
    case GM_PLUGIN_INPUT_KEY_VOL_DOWN: return MC_IN_VOLUME_DOWN;
    default: return MC_IN_NONE;
    }
}

/* Head gestures also happen by accident: leave them off unless someone asks for them. */
static inline mc_input_t mc_from_gesture(uint16_t gesture, bool active)
{
    if (!active) return MC_IN_NONE;
    return gesture == GM_PLUGIN_IMU_GESTURE_LEFT ? MC_IN_HEAD_LEFT : gesture == GM_PLUGIN_IMU_GESTURE_RIGHT ? MC_IN_HEAD_RIGHT : gesture == GM_PLUGIN_IMU_GESTURE_NOD ? MC_IN_NOD : MC_IN_NONE;
}

static inline bool mc_is_scroll(mc_input_t in) { return in == MC_IN_WHEEL_DOWN || in == MC_IN_WHEEL_UP; }

/* Rings report one swipe as several steps. True if this one counts. Used so far:
 * 60 ms for scrolling text, 90 to 160 for lists, 350 for changing videos. */
static inline bool mc_step(uint32_t *last, uint32_t now, uint32_t gap)
{
    if (now - *last < gap) return false;
    *last = now;
    return true;
}

/* The character of a Bluetooth keyboard's key (HID usage, US layout), or 0. Never log it. */
static inline char mc_typed(const gm_plugin_input_event_t *e)
{
    static const char plain[] = "1234567890\0\0\0\0 -=[]\\\0;'`,./", upper[] = "!@#$%^&*()\0\0\0\0 _+{}|\0:\"~<>?";
    const uint16_t u = e->usage_id;
    if (e->usage_page != 7U || (e->phase != GM_PLUGIN_INPUT_PHASE_DOWN && e->phase != GM_PLUGIN_INPUT_PHASE_REPEAT) || (e->modifiers & 0x99U) != 0U) return 0; /* with Ctrl or Cmd it is a command */
    if (u >= 4U && u <= 29U) return (char)(((e->modifiers & 0x22U) != 0U ? 'A' : 'a') + u - 4U);
    return u >= 30U && u <= 56U ? ((e->modifiers & 0x22U) != 0U ? upper : plain)[u - 30U] : 0;
}

/* Subscribes to or leaves the ring's events. *active holds the present state. */
static inline void mc_listen(const gm_plugin_input_extension_api_t *input, bool want, bool *active, gm_plugin_input_callback_t callback, void *context)
{
    if (input == NULL || want == *active) return;
    if (want) *active = input->subscribe(GM_PLUGIN_INPUT_CLASS_KEY | GM_PLUGIN_INPUT_CLASS_REL | GM_PLUGIN_INPUT_CLASS_TOUCH, callback, context) == GM_PLUGIN_OK;
    else { input->unsubscribe(); *active = false; }
}

/* A pointer moved by turning the head. Positions are in 1/256 pixel. A slow average of small
 * rates is taken as sensor drift. Which axis is which must be confirmed on real glasses. */
typedef struct { int32_t x, y, drift_x, drift_y; uint32_t at; uint8_t speed; bool swap_x, swap_y; } mc_cursor_t; /* speed: 8 is normal */
static inline void mc_cursor_center(mc_cursor_t *c, uint32_t width, uint32_t height, uint32_t now)
{
    c->x = (int32_t)width * 128; c->y = (int32_t)height * 128; c->drift_x = c->drift_y = 0; c->at = now;
}
static inline void mc_cursor_move(mc_cursor_t *c, const int16_t gyro[3], uint32_t width, uint32_t height, uint32_t now)
{
    const int32_t elapsed = mc_clamp((int32_t)(now - c->at), 0, 50);
    int32_t turn = gyro[2], tilt = ((int32_t)gyro[0] - gyro[1]) / 2;
    c->at = now;
    if (c->swap_x) turn = -turn;
    if (c->swap_y) tilt = -tilt;
    if (turn - c->drift_x / 64 < 160 && turn - c->drift_x / 64 > -160) c->drift_x += turn - c->drift_x / 64;
    if (tilt - c->drift_y / 64 < 160 && tilt - c->drift_y / 64 > -160) c->drift_y += tilt - c->drift_y / 64;
    turn -= c->drift_x / 64; tilt -= c->drift_y / 64;
    if (turn < 60 && turn > -60) turn = 0; /* a still head keeps a still pointer */
    if (tilt < 60 && tilt > -60) tilt = 0;
    c->x = mc_clamp(c->x + turn * elapsed / 64 * c->speed / 8, 0, ((int32_t)width - 1) * 256);
    c->y = mc_clamp(c->y + tilt * elapsed / 64 * c->speed / 8, 0, ((int32_t)height - 1) * 256);
}
#endif
