# Source Studio, glasses app

Draws every widget from a small tree of nodes that the phone app `source-studio` sends. It measures and places text with the fonts of the glasses, keeps the focus and scroll position, and reports ring and button input. It has no knowledge of single widgets, no network and no storage.

Only changed nodes are sent. The view stays visible without a connection and is marked as old.

Messages start with `version:u8=1 op:u8 epoch:u16 sequence:u32`, little endian, on channels 19795 (to the glasses) and 19796 (to the phone). The layout has a twin in `runtime/layout.js`; `tests/glasses.test.mjs` compares them.
