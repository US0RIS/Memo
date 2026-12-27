/* What the phone and the glasses say to each other, inside the Core Library's message frame.
 * Phone side: link.js and runtime/tree.js. */
#ifndef SOURCE_PROTOCOL_H
#define SOURCE_PROTOCOL_H
#define CHANNEL_DOWN 0x4D53U
#define CHANNEL_UP 0x4D54U
enum {
    DOWN_HELLO = 1,
    DOWN_VIEW,   /* sequence: revision. views:u8 index:u8 flags:u8 focus:u8 nodes:u8 node... */
    DOWN_PATCH,  /* sequence: revision, base:u32 count:u8 { index:u8 size:u16 node }... */
    DOWN_TOAST,  /* ms:u16 text */
    DOWN_ASSET,  /* id:u16 width:u16 height:u16 row:u16, 32 rows as a compressed strip */
    DOWN_PING, DOWN_REPORT, DOWN_SINK, DOWN_LAYOUT, DOWN_CLOSE
};
enum {
    UP_INFO = 1, /* width:u16 height:u16 battery:u8 flags:u8 heights:u16[2] widths:u8[2][95] */
    UP_ACTION,   /* sequence: revision, action:u8 */
    UP_NAV,      /* sequence: revision, 1 next or 255 previous */
    UP_BACK, UP_MENU,
    UP_SHOWN,    /* sequence: revision, ms:u16 (from arriving until handed to the display) changed:u8 */
    UP_PONG, UP_REPORT,
    UP_REFUSED,  /* sequence: what was refused, op:u8 reason:u8 */
    UP_CLOSED, UP_SINK,
    UP_LAYOUT,   /* sequence: revision, scroll:i16 { x y w h:i16 }... in the order of the nodes */
    UP_FOCUS     /* sequence: revision, action:u8 */
};
enum { REFUSED_FORMAT = 1, REFUSED_BASE, REFUSED_MEMORY };
enum { FLAG_MODAL = 1, FLAG_GUARD = 2, FLAG_STALE = 4 };
enum { K_BOX = 1, K_TEXT, K_BIG, K_ICON, K_BAR, K_GAUGE, K_CHART, K_RULE, K_SPACE, K_IMAGE, K_TOGGLE };
#define MAX_NODES 96U
#define MAX_DEPTH 14U
#define MAX_BODY 8000U
#define MAX_CHILDREN 95U
#endif
