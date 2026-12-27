# Widget format reference

Made by `tools/make-reference.mjs` from the text the built-in agent works with. The structure is also in [source.widget-1.schema.json](source.widget-1.schema.json).

# Widget format
A widget is one JSON object: spec "source.widget/1", id (lowercase-with-dashes), name, version "1.0.0", description, category (weather, development, home, travel, news, time, health, finance, media, system, other), icon, service {name,docs}, settings, credentials, permissions, sources, state, values, views, actions, notify. Only these keys exist.

Expressions compute; templates are text with {{ expression }}. Fields marked expr take an expression without braces ("weather.current.temp"); fields marked text take a template ("{{ weather.current.temp }} km"). Texts inside expressions need quotes: 'like this'. Operators: + - * / % == != < <= > >= && || ! ?? ?: and a.b, a[0], a[-1] (last). There is no other syntax: no arrow functions, no methods, no assignments. In filter, map, sort, find, some, every, count, sum, avg, group and unique the second argument is an expression about item (and index): filter(list, item.x > 3), sort(list, item.x, 'desc').
Functions: filter, map, find, some, every, count, sort, sum, avg, unique, group, min, max, take, skip, slice, first, last, reverse, concat, flat, range, zip, indexOf, length, keys, values, contains, join, split, abs, round, floor, ceil, sqrt, clamp, number, string, bool, fixed, format, compact, percent, money, bytes, convert, upper, lower, title, trim, replace, startsWith, short, stripHtml, date, time, ago, duration, until, compass, distance.
Names in expressions: source ids, names from "values", state.x, settings.x, status.<source>.{error,loading,updated,stale}, now (ms), location.{latitude,longitude} (only with permissions.location). Missing data gives null, never an error: use ?? for a fallback. Times: ago(t), until(t), date(t, 'HH:mm'), date(t, 'ddd D'), time(t) gives ms. They accept seconds, milliseconds and ISO texts.

settings: [{key,label,type: text|number|toggle|choice,default,options,help}]. What someone may want to change (place, repository, unit) belongs here, with a good default taken from the request.
credentials: [{id,label,type: bearer|header|query|basic|oauth2,name (header or parameter),prefix,hosts,help,url,optional}]. Never put a key anywhere; refer to it with "auth": "<id>" in a source.
permissions: {hosts:["api.example.com"], write, localNetwork, notify, location, companion:[feeds], process:[names]}. Ask only for what is used.
sources: [{id,type: http|graphql|sse|websocket|companion|webhook,url,query,headers,auth,format: json|xml|rss|csv|ics|text,refresh (seconds, 0 = once),cache,when,select,expect:["full.path.from.the.top"]}]. The data is available under the id. The host in url must be fixed; path and query may contain templates. A source that uses the data of another waits for it. Query values are encoded for you. Choose the slowest refresh that is still useful.
state: {name: start value} changes with actions. values: {name: expr}.
views: [{id,title,when,body}]. The ring moves between views by itself; do not build navigation buttons for that.
actions: {name: {do: set|toggle|cycle|refresh|view|request|process, ...}}; onPress takes such a name or object. request with method POST, PUT, PATCH or DELETE changes something outside: only if it was asked for, with permissions.write, a clear label, and impact "high" for anything hard to undo.
notify: [{id,when,title,text,every}].

# Components (* = required; all also take when, grow, width, height)
column: children below each other. gap: number, pad: number, align: start|center|end|stretch, justify: start|center|end|between, children*: components, onPress: action
row: children side by side. gap: number, pad: number, align: start|center|end|stretch, justify: start|center|end|between, children*: components, onPress: action
overlay: children on top of each other. gap: number, pad: number, align: start|center|end|stretch, justify: start|center|end|between, children*: components
card: outlined group, children below each other. gap: number, pad: number, align: start|center|end|stretch, justify: start|center|end|between, children*: components, onPress: action, direction: column|row
text: wrapped text. text*: text, size: normal|large, level: primary|secondary|faint, align: start|center|end, lines: number
heading: one line of large text. text*: text, level: primary|secondary|faint, align: start|center|end
value: a big number with an optional unit and label; size huge draws large digits. value*: expr, unit: text, label: text, size: normal|large|huge, level: primary|secondary|faint, align: start|center|end
icon: a line icon by name. name*: text, size: normal|large, level: primary|secondary|faint
image: a picture from a permitted host, shown in green shades. url*: text, width: px or "50%", height*: px or "50%"
progress: a bar from min to max. value*: expr, min: expr, max: expr, label: text
gauge: a round gauge with the value in the middle. value*: expr, min: expr, max: expr, text: text, label: text, size: number
sparkline: a small line without labels. values*: expr, height: px or "50%"
line: a line chart with the highest and lowest value and labels below. values*: expr, labels: expr, height: px or "50%", min: expr, max: expr, unit: text, marker: expr
bars: a bar chart with labels below, up to 32 bars. values*: expr, labels: expr, height: px or "50%", min: expr, max: expr, unit: text, marker: expr
table: rows with columns; column.text uses item. items*: expr, columns*: [{title,text,width,align,level}], limit: number, empty: text, onPress: action
list: repeats the node `each` for every item; use item and index inside. items*: expr, each*: component, limit: number, empty: text, gap: number, direction: column|row
divider: a thin line. 
spacer: empty space that grows. size: number
button: pressable with the ring. text*: text, icon: text, onPress*: action
toggle: on/off switch. text*: text, value*: expr, onPress*: action
select: shows one of several choices; each press goes to the next. label: text, key*: name in state or settings, options*: list
status: icon and text for a state. state*: expr, text*: text
Levels: primary (bright), secondary, faint. Icons: dot, sun, moon, cloud, partly, rain, snow, storm, fog, wind, drop, thermometer, plane, car, train, walk, map, compass, branch, commit, pull, issue, bug, code, bot, server, cpu, memory, disk, network, battery, home, light, lock, unlock, door, fan, plug, play, pause, stop, refresh, list, chart, star, heart, bell, mail, chat, user, music, money, up, down, left, right, globe, news, calendar, clock, check, close, alert, info, settings, grid, offline, key, camera, package.

# Screen
600 x 350 pixels, see-through, one green colour. Unlit pixels show the real world. Content area 560 x 322, 306 high when there are several views. A line of normal text is 35 px high and fits about 45 characters; large 44 px, about 36. A huge value is 84 px. So one view holds at most 8 lines: show less, larger. No decoration, no frames around everything. Put the most important fact first and big. A view should not need scrolling unless it is a list.
Limits: 8 views, 96 components per view, 8 sources.

# Example
{"spec":"source.widget/1","id":"bike-share","name":"Bike share","version":"1.0.0","category":"travel","icon":"map","description":"Free bikes near one station.","service":{"name":"Example Bikes","docs":"https://docs.example.com"},"settings":[{"key":"station","label":"Station","type":"text","default":"Main Street"}],"permissions":{"hosts":["api.example.com"]},"sources":[{"id":"bikes","type":"http","url":"https://api.example.com/v1/stations","query":{"name":"{{ settings.station }}"},"refresh":120,"expect":["stations.0.free"]}],"values":{"here":"bikes.stations[0]","busy":"here.free < 3"},"views":[{"id":"now","title":"Now","body":{"type":"column","gap":14,"justify":"between","grow":1,"children":[{"type":"text","text":"{{ here.name }}","level":"secondary","lines":1},{"type":"value","value":"here.free","unit":"bikes","label":"{{ busy ? 'Nearly empty' : 'Plenty left' }}","size":"huge"},{"type":"progress","value":"here.free","max":"here.docks"}]}},{"id":"near","title":"Nearby","body":{"type":"table","items":"sort(filter(bikes.stations, item.free > 0), item.distance)","limit":6,"columns":[{"title":"Station","text":"{{ item.name }}"},{"title":"Bikes","text":"{{ item.free }}","width":90,"align":"end"}]}}]}

## Example

```json
{
 "spec": "source.widget/1",
 "id": "bike-share",
 "name": "Bike share",
 "version": "1.0.0",
 "category": "travel",
 "icon": "map",
 "description": "Free bikes near one station.",
 "service": {
  "name": "Example Bikes",
  "docs": "https://docs.example.com"
 },
 "settings": [
  {
   "key": "station",
   "label": "Station",
   "type": "text",
   "default": "Main Street"
  }
 ],
 "permissions": {
  "hosts": [
   "api.example.com"
  ]
 },
 "sources": [
  {
   "id": "bikes",
   "type": "http",
   "url": "https://api.example.com/v1/stations",
   "query": {
    "name": "{{ settings.station }}"
   },
   "refresh": 120,
   "expect": [
    "stations.0.free"
   ]
  }
 ],
 "values": {
  "here": "bikes.stations[0]",
  "busy": "here.free < 3"
 },
 "views": [
  {
   "id": "now",
   "title": "Now",
   "body": {
    "type": "column",
    "gap": 14,
    "justify": "between",
    "grow": 1,
    "children": [
     {
      "type": "text",
      "text": "{{ here.name }}",
      "level": "secondary",
      "lines": 1
     },
     {
      "type": "value",
      "value": "here.free",
      "unit": "bikes",
      "label": "{{ busy ? 'Nearly empty' : 'Plenty left' }}",
      "size": "huge"
     },
     {
      "type": "progress",
      "value": "here.free",
      "max": "here.docks"
     }
    ]
   }
  },
  {
   "id": "near",
   "title": "Nearby",
   "body": {
    "type": "table",
    "items": "sort(filter(bikes.stations, item.free > 0), item.distance)",
    "limit": 6,
    "columns": [
     {
      "title": "Station",
      "text": "{{ item.name }}"
     },
     {
      "title": "Bikes",
      "text": "{{ item.free }}",
      "width": 90,
      "align": "end"
     }
    ]
   }
  }
 ]
}
```
