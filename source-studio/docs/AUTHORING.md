# Writing widgets by hand

A widget is one JSON file. Start from an example in `PhoneSDK/examples/source-studio/gallery`, or in the app with **Create > From an address**, which builds a simple widget around any JSON address.

1. **Sources** name what is loaded. The data appears under the source's id.
2. **Values** are expressions computed from it.
3. **Views** are what the ring moves through. Each has one body made of components.
4. **Permissions** list every host. Ask for nothing else.

Advice for the glasses:
- One thing per view that can be read at a glance. The display is 600 × 350.
- Black is see-through. Do not fill areas.
- Use `??` for anything that may be missing, and give lists an empty text.
- Choose the slowest refresh that is still useful.
- Put places, names and units into settings, never private data into the definition.

Check a file with the editor in the app, or with the `validate_widget` tool of `companion/mcp.mjs`. The complete format is in [FORMAT.md](FORMAT.md), the structure in [source.widget-1.schema.json](source.widget-1.schema.json).
