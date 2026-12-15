"""Liquid-glass presentation for the offline desktop.

Plain Tk only: bundled PNG art drawn as canvas items, no image library and no network.
Presentation and input routing only. No keys, no request parsing, no file writes.
"""
import bisect
import json
import math
import re
import time
import tkinter as tk
import tkinter.font as tkfont
from pathlib import Path

ART = Path(__file__).with_name('glass')
INK, SOFT, FAINT = '#FFFFFF', '#D4DCF6', '#93A0CC'   # INK and SOFT stay above 205 in every channel (the VM test reads them)
GOOD, WARN, BAD = '#7DF0C4', '#FFD88A', '#FF9AA6'
FIELD = '#080B26'            # must equal the opaque body of glass/field.png
FLOOD = '#ECF0FA'            # the keyhole light in the brand mark
FONT, MONO = 'Inter', 'DejaVu Sans Mono'


# New canvas items wait off screen until the first layout places them, so a screen never flashes unplaced text.
OFF = -4000


class Stage(tk.Canvas):
    """One canvas holds the whole interface: wallpaper, glass panels, text and controls."""

    def __init__(self, root):
        super().__init__(root, bg='#070A22', highlightthickness=0, bd=0, takefocus=True)
        self.meta = json.loads((ART / 'glass.json').read_text(encoding='utf-8'))
        self._photos, self._nine, self._fonts = {}, {}, {}
        self.scale = 1.1 if root.winfo_screenheight() >= 1000 else 0.86     # compact by design
        self.focusables, self.current = [], None
        self.first = None               # where the keyboard starts on this screen, when not on its first field or main action
        self.body = Body(self)
        self.shell = []                 # fixed elements: bars, rail, status
        self.scroll, self.content_height = 0, 0
        self.top, self.left, self.bottom_gap, self.column = 0, 0, 0, 860
        self._pending = None
        self._wall = None
        self._masks = {}
        self.on_layout = None
        self.on_focus = None
        self.bind('<Configure>', lambda _e: self.request_layout())
        for key in ('<Tab>',): self.bind(key, lambda _e: self.step(1))
        for key in ('<Shift-Tab>', '<ISO_Left_Tab>'):
            try: self.bind(key, lambda _e: self.step(-1))
            except tk.TclError: pass
        self.bind('<Return>', lambda _e: self.activate()); self.bind('<KP_Enter>', lambda _e: self.activate())
        self.bind('<space>', lambda _e: self.activate())
        self.bind('<Down>', lambda _e: self.scroll_by(60)); self.bind('<Up>', lambda _e: self.scroll_by(-60))
        self.bind('<Next>', lambda _e: self.scroll_by(self.winfo_height() * 0.7)); self.bind('<Prior>', lambda _e: self.scroll_by(-self.winfo_height() * 0.7))
        self.bind('<Button-4>', lambda _e: self.scroll_by(-80)); self.bind('<Button-5>', lambda _e: self.scroll_by(80))
        self.bind('<MouseWheel>', lambda e: self.scroll_by(-e.delta / 120 * 80))
        self.bind('<Button-1>', lambda _e: self.focus_set(), add='+')

    # ---- art ----
    def unit(self, value): return round(value * self.scale)

    SIZES = {'logo': (28, 36, 44, 96, 120, 150), 'coin': (28, 34, 44, 64, 88, 112), 'glyph': (18, 22)}

    def sized(self, name):
        """Marks, coins and glyphs are bundled at fixed pixel sizes: use the one that suits this screen's scale."""
        match = re.fullmatch(r'(logo|coin|glyph)((?:-[a-z]+)*)-(\d+)', name)
        if not match: return name
        options = self.SIZES[match.group(1)]
        best = max((size for size in options if size <= int(match.group(3)) * self.scale + 2), default=options[0])
        return '%s%s-%d' % (match.group(1), match.group(2), best)

    def photo(self, name):
        name = self.sized(name)
        if name not in self._photos: self._photos[name] = tk.PhotoImage(master=self, file=str(ART / (name + '.png')))
        return self._photos[name]

    def font(self, size, bold=False, mono=False):
        key = (size, bool(bold), bool(mono))
        if key not in self._fonts:
            self._fonts[key] = tkfont.Font(root=self, family=MONO if mono else FONT, size=-max(10, round(size * self.scale)), weight='bold' if bold else 'normal')
        return self._fonts[key]

    def nine(self, kind, width, height):
        """Stretch a 9-slice glass tile to any size. Corners are copied, edges and centre are tiled."""
        info = self.meta['slices'][kind]; c = info['corner']
        width, height = max(int(width), 2 * c + 1), max(int(height), 2 * c + 1)
        key = (kind, width, height)
        if key in self._nine: return self._nine[key]
        if len(self._nine) > 160: self._nine.clear()
        src = self.photo(kind); s = info['size']
        image = tk.PhotoImage(master=self, width=width, height=height)
        def copy(fx1, fy1, fx2, fy2, tx1, ty1, tx2, ty2):
            if tx2 > tx1 and ty2 > ty1:
                self.tk.call(image, 'copy', src, '-from', fx1, fy1, fx2, fy2, '-to', tx1, ty1, tx2, ty2, '-compositingrule', 'set')
        copy(0, 0, c, c, 0, 0, c, c); copy(s - c, 0, s, c, width - c, 0, width, c)
        copy(0, s - c, c, s, 0, height - c, c, height); copy(s - c, s - c, s, s, width - c, height - c, width, height)
        copy(c, 0, s - c, c, c, 0, width - c, c); copy(c, s - c, s - c, s, c, height - c, width - c, height)
        copy(0, c, c, s - c, 0, c, c, height - c); copy(s - c, c, s, s - c, width - c, c, width, height - c)
        copy(c, c, s - c, s - c, c, c, width - c, height - c)
        self._nine[key] = image
        return image

    def tiled(self, name, width, height):
        key = ('tile', name, width, height)
        if key not in self._nine:
            image = tk.PhotoImage(master=self, width=width, height=height)
            self.tk.call(image, 'copy', self.photo(name), '-to', 0, 0, width, height, '-compositingrule', 'set')
            self._nine[key] = image
        return self._nine[key]

    def pill_height(self, compact=False):
        if self.scale > 1: return 44 if compact else 52
        return 36 if compact else 44

    # ---- layout ----
    def request_layout(self):
        if self._pending is None: self._pending = self.winfo_toplevel().after_idle(self.layout)

    def layout(self):
        self._pending = None
        if not self.winfo_exists(): return
        width, height = self.winfo_width(), self.winfo_height()
        if width < 50 or height < 50: return
        if self._wall is None or self._wall[1:] != (width, height):
            wall = self.photo('wallpaper')
            if width > wall.width() or height > wall.height():
                key = 'wallpaper@2'
                if key not in self._photos: self._photos[key] = wall.zoom(2)
                wall = self._photos[key]
            self.delete('wall')
            self.create_image(width // 2, height // 2, image=wall, tags=('wall',)); self.tag_lower('wall')
            self._wall = (wall, width, height)
        if self.on_layout: self.on_layout(width, height)
        column = min(self.unit(self.column), width - self.left - self.unit(28))
        x = self.left + max(0, (width - self.left - column) // 2)
        view = height - self.top - self.bottom_gap
        self.content_height = self.body.measure(x, self.top - self.scroll, column)
        limit = max(0, self.content_height - view)
        if self.scroll > limit:
            self.scroll = limit; self.content_height = self.body.measure(x, self.top - self.scroll, column)
        self.mask(width, height)
        self.tag_raise('mask'); self.tag_raise('shell'); self.tag_raise('overlay')

    def mask(self, width, height):
        """Scrolled content must not show through the top bar or the status line: both strips are covered
        with the same piece of wallpaper that lies behind them."""
        wall = self._wall[0]
        ox, oy = width // 2 - wall.width() // 2, height // 2 - wall.height() // 2
        for tag, y1, y2 in (('mask-top', 0, self.top - self.unit(4)), ('mask-bottom', height - self.bottom_gap + self.unit(4), height)):
            key = (width, height, y1, y2, str(wall))
            if self.top <= 0 or y2 <= y1 or self._masks.get(tag, (None,))[0] == key: continue
            sx1, sx2 = max(0, -ox), min(wall.width(), width - ox)
            sy1, sy2 = max(0, y1 - oy), min(wall.height(), y2 - oy)
            if sx2 <= sx1 or sy2 <= sy1: continue
            image = tk.PhotoImage(master=self, width=width, height=y2 - y1)
            self.tk.call(image, 'copy', wall, '-from', sx1, sy1, sx2, sy2, '-to', sx1 + ox, sy1 + oy - y1, '-compositingrule', 'set')
            self.delete(tag); self.create_image(0, y1, anchor='nw', image=image, tags=('mask', tag))
            self._masks[tag] = (key, image)

    def scroll_by(self, amount):
        view = self.winfo_height() - self.top - self.bottom_gap
        target = max(0, min(max(0, self.content_height - view), self.scroll + int(amount)))
        if target != self.scroll: self.scroll = target; self.layout()
        return 'break'

    def reveal(self, element):
        view_bottom = self.winfo_height() - self.bottom_gap
        if element.y + element.h > view_bottom: self.scroll_by(element.y + element.h - view_bottom + 16)
        elif element.y < self.top: self.scroll_by(element.y - self.top - 16)

    # ---- keyboard focus (controls are canvas items, so the stage keeps its own order) ----
    def order(self):
        return [f for f in self.focusables if f.alive and f.enabled()]

    def focus_on(self, target):
        if self.current is target: return
        if self.current is not None and self.current.alive: self.current.focused(False)
        self.current = target
        if target is not None:
            target.focused(True)
            if target.scrolls: self.reveal(target)
        if self.on_focus: self.on_focus()

    def step(self, direction):
        order = self.order()
        if not order: return 'break'
        if self.current in order: index = order.index(self.current)
        elif direction > 0:
            # Nothing focused yet: the first Tab goes to the screen's own first control, not to the rail.
            own = [position for position, f in enumerate(order) if f.scrolls]
            index = (own[0] if own else 0) - 1
        else: index = 0
        self.focus_on(order[(index + direction) % len(order)])
        return 'break'

    def activate(self):
        if self.current is not None and self.current.alive and self.current.enabled(): self.current.activate()
        return 'break'

    def forget_dead(self):
        self.focusables = [f for f in self.focusables if f.alive]
        if self.current is not None and not self.current.alive: self.current = None
        if self.first is not None and not self.first.alive: self.first = None

    def focus_before(self, anchor, since):
        """Controls created after position `since` take their place in the keyboard order just before `anchor`
        (a block that opens in the middle of a form must not be reached after the form's buttons)."""
        moved = self.focusables[since:]
        if anchor not in self.focusables[:since] or not moved: return
        del self.focusables[since:]
        at = self.focusables.index(anchor)
        self.focusables[at:at] = moved


class Element:
    scrolls = True
    shrinks = False
    gap = 10

    def __init__(self, stage, parent=None):
        self.stage, self.parent, self.items, self.opts = stage, parent, [], {}
        self.alive, self.x, self.y, self.w, self.h = True, 0, 0, 0, 0
        if parent is not None: parent.children.append(self)
        stage.request_layout()

    def tags(self): return ('shell',) if not self.scrolls else ('content',)

    def pack(self, **options):
        """Layout hints only: side='left' shares a row, fill='x' takes the full width."""
        self.opts.update(options); self.stage.request_layout(); return self
    pack_configure = pack

    def natural(self, width): return width
    def winfo_exists(self): return self.alive
    def winfo_children(self): return []

    def show(self, visible):
        for item in self.items: self.stage.itemconfigure(item, state='normal' if visible else 'hidden')

    def destroy(self):
        if not self.alive: return
        self.alive = False
        for item in self.items: self.stage.delete(item)
        self.items = []
        if self.parent is not None and self in self.parent.children: self.parent.children.remove(self)
        self.stage.request_layout()


def flow(children, x, y, width, centre=False):
    """Vertical flow; elements packed with side='left' share one row."""
    cursor, index, last = y, 0, 0
    children = [c for c in children if c.alive]
    while index < len(children):
        element = children[index]
        if element.opts.get('side') == 'left':
            row = []
            while index < len(children) and children[index].opts.get('side') == 'left':
                row.append(children[index]); index += 1
            total = sum(min(e.natural(width), width) for e in row) + 12 * (len(row) - 1)
            cx, tall = (x + max(0, (width - total) // 2)) if centre else x, 0
            for e in row:
                w = min(e.natural(width), max(40, x + width - cx))
                tall = max(tall, e.place(cx, cursor, w)); cx += w + 12
            last = row[-1].gap; cursor += tall + last
        else:
            w = width if (element.opts.get('fill') in ('x', 'both') or not element.shrinks) else min(width, element.natural(width))
            ex = x + (width - w) // 2 if (centre or element.opts.get('anchor') == 'center') else x
            last = element.gap; cursor += element.place(ex, cursor, w) + last; index += 1
    return cursor - y - last if children else 0


class Container(Element):
    shrinks = False
    def __init__(self, stage, parent=None):
        self.children = []
        super().__init__(stage, parent)
    def winfo_children(self): return list(self.children)
    def destroy(self):
        for child in list(self.children): child.destroy()
        super().destroy()
    def show(self, visible):
        super().show(visible)
        for child in self.children: child.show(visible)


class Body(Container):
    """The scrolling column of the current screen."""
    def __init__(self, stage):
        self.children = []; self.stage = stage; self.parent = None; self.items = []; self.opts = {}; self.alive = True
        self.x = self.y = self.w = self.h = 0
    def measure(self, x, y, width):
        self.x, self.y, self.w = x, y, width
        self.h = flow(self.children, x, y, width)
        return self.h
    def clear(self):
        for child in list(self.children): child.destroy()
        self.stage.forget_dead()


class Card(Container):
    gap = 18
    def __init__(self, stage, parent, kind='card', pad=26, centre=False, width=None):
        super().__init__(stage, parent)
        self.kind, self.pad, self.centre, self.fixed = kind, pad, centre, width
        if width: self.opts['anchor'] = 'center'
        self.items = [stage.create_image(OFF, OFF, anchor='nw', tags=self.tags())]
    def natural(self, width): return min(width, self.stage.unit(self.fixed)) if self.fixed else width
    @property
    def shrinks(self): return bool(self.fixed)
    def place(self, x, y, width):
        st = self.stage; pad = st.unit(self.pad)
        self.x, self.y, self.w = x, y, width
        inner = flow(self.children, x + pad, y + pad, width - 2 * pad, self.centre)
        self.h = inner + 2 * pad
        m = st.meta['slices'][self.kind]['margin']
        st.itemconfigure(self.items[0], image=st.nine(self.kind, width + 2 * m, self.h + 2 * m))
        st.coords(self.items[0], x - m, y - m)
        return self.h


class Group(Container):
    """An invisible box inside a card: its children flow as one block, so the block can be filled or emptied in place."""
    def __init__(self, stage, parent):
        super().__init__(stage, parent)
        self.centre = getattr(parent, 'centre', False)
    @property
    def gap(self): return 10 if any(child.alive for child in self.children) else 0     # an empty block takes no room
    def place(self, x, y, width):
        self.x, self.y, self.w = x, y, width
        self.h = flow(self.children, x, y, width, self.centre)
        return self.h


class Line(Element):
    """One list row: optional picture, a title with a quiet second line, and one action on the right."""
    gap = 10
    def __init__(self, stage, parent, title, note='', picture=None, action=None, command=None, primary=False, mono=False):
        super().__init__(stage, parent)
        tags = self.tags()
        self.picture = stage.photo(picture) if picture else None
        self.items = [stage.create_image(OFF, OFF, anchor='nw', image=stage.nine('row', 80, 60), tags=tags),
                      stage.create_text(OFF, OFF, anchor='nw', text=title, font=stage.font(15, True), fill=INK, tags=tags),
                      stage.create_text(OFF, OFF, anchor='nw', text=note, font=stage.font(12, False, mono), fill=SOFT, tags=tags)]
        if self.picture: self.items.append(stage.create_image(OFF, OFF, anchor='nw', image=self.picture, tags=tags))
        self.note = note
        self.button = Button(stage, None, action, command, primary, compact=True) if action else None
        if self.button: self.button.name = title + ' / ' + action     # tells equal actions on different rows apart
    def place(self, x, y, width):
        st = self.stage; pad = st.unit(16); self.x, self.y, self.w = x, y, width
        left = x + pad + ((self.picture.width() + st.unit(14)) if self.picture else 0)
        button_w = self.button.natural(width) if self.button else 0
        text_w = max(80, x + width - pad - button_w - st.unit(14) - left)
        st.itemconfigure(self.items[1], width=text_w, state='normal'); st.itemconfigure(self.items[2], width=text_w, state='normal')   # measured while visible
        st.coords(self.items[1], left, y + pad)
        title = st.bbox(self.items[1]); cursor = (title[3] if title else y + pad) + st.unit(2)
        st.coords(self.items[2], left, cursor)
        note = st.bbox(self.items[2]) if self.note else None
        bottom = (note[3] if note else cursor)
        self.h = max(bottom - y + pad, st.unit(64), (self.picture.height() + 2 * pad) if self.picture else 0)
        st.itemconfigure(self.items[0], image=st.nine('row', width, self.h)); st.coords(self.items[0], x, y)
        if self.picture: st.coords(self.items[3], x + pad, y + (self.h - self.picture.height()) // 2)
        self.show(not (y < st.top - 4))
        if self.button:
            self.button.place(x + width - pad - button_w, y + (self.h - self.button.height()) // 2, button_w)
        return self.h
    def destroy(self):
        if self.button: self.button.destroy()
        super().destroy()


class Pair(Element):
    """A quiet label on the left and its value on the right, on one line."""
    gap = 8
    def __init__(self, stage, parent, label, value, color=INK, mono=False):
        super().__init__(stage, parent)
        tags = self.tags()
        self.items = [stage.create_text(OFF, OFF, anchor='nw', text=label, font=stage.font(13), fill=SOFT, tags=tags),
                      stage.create_text(OFF, OFF, anchor='ne', text=str(value), font=stage.font(13, True, mono), fill=color, justify='right', tags=tags)]
    def place(self, x, y, width):
        st = self.stage; self.x, self.y, self.w = x, y, width
        st.itemconfigure(self.items[0], width=max(60, round(width * 0.36)), state='normal'); st.itemconfigure(self.items[1], width=max(60, round(width * 0.60)), state='normal')   # measured while visible
        st.coords(self.items[0], x, y); st.coords(self.items[1], x + width, y)
        boxes = [st.bbox(i) for i in self.items]
        self.h = max((b[3] - b[1]) if b else 0 for b in boxes)
        self.show(not (y < st.top - 4))
        return self.h


class Text(Element):
    shrinks = False
    gap = 8
    def __init__(self, stage, parent, text, size=14, color=SOFT, bold=False, mono=False, align='left'):
        super().__init__(stage, parent)
        self.align = align
        self.items = [stage.create_text(OFF, OFF, anchor='nw' if align == 'left' else 'n', text=str(text), font=stage.font(size, bold, mono),
                                        fill=color, justify=align, tags=self.tags())]
    def place(self, x, y, width):
        st = self.stage; self.x, self.y, self.w = x, y, width
        centred = self.align == 'center' or getattr(self.parent, 'centre', False)
        # A hidden canvas item has no bounding box. Measure while visible, or text scrolled above the
        # top would lose its height and pull the rest of the page up with it.
        st.itemconfigure(self.items[0], width=max(60, width), anchor='n' if centred else 'nw', justify='center' if centred else 'left', state='normal')
        st.coords(self.items[0], x + width // 2 if centred else x, y)
        box = st.bbox(self.items[0]); self.h = (box[3] - box[1]) if box else 0
        st.itemconfigure(self.items[0], state='hidden' if self.scrolls and y < st.top - 4 else 'normal')
        return self.h
    def configure(self, **options):
        if not self.alive: return
        if 'text' in options: self.stage.itemconfigure(self.items[0], text=str(options['text'])); self.stage.request_layout()
        color = options.get('fg', options.get('fill', options.get('color')))
        if color: self.stage.itemconfigure(self.items[0], fill=color)
    config = configure
    def cget(self, key): return self.stage.itemcget(self.items[0], 'text' if key == 'text' else 'fill')


class Picture(Element):
    shrinks = True
    gap = 12
    def __init__(self, stage, parent, name, badge=None):
        super().__init__(stage, parent)
        self.image = stage.photo(name); self.badge = stage.photo(badge) if badge else None
        self.items = [stage.create_image(OFF, OFF, anchor='nw', image=self.image, tags=self.tags())]
        if self.badge: self.items.append(stage.create_image(OFF, OFF, anchor='nw', image=self.badge, tags=self.tags()))
    def natural(self, width): return self.image.width() + (self.badge.width() // 3 if self.badge else 0)
    def place(self, x, y, width):
        st = self.stage; self.x, self.y, self.w, self.h = x, y, width, self.image.height()
        left = x + max(0, (width - self.natural(width)) // 2) if getattr(self.parent, 'centre', False) else x
        st.coords(self.items[0], left, y)
        if self.badge: st.coords(self.items[1], left + self.image.width() - self.badge.width() * 2 // 3, y + self.image.height() - self.badge.height())
        self.show(not (self.scrolls and y < st.top - 4))
        return self.h


class Button(Element):
    """A glass pill. Mouse, Tab/Shift+Tab and Enter/Space all work."""
    shrinks = True
    gap = 12
    def __init__(self, stage, parent, text, command, primary=False, compact=False, glyph=None):
        super().__init__(stage, parent)
        self.text, self.command, self.primary, self.compact, self.glyph = text, command, primary, compact, glyph
        self.state, self.hover, self.has_focus = 'normal', False, False
        tags = self.tags()
        self.items = [stage.create_image(OFF, OFF, anchor='nw', tags=tags), stage.create_image(OFF, OFF, anchor='nw', state='hidden', tags=tags),
                      stage.create_text(OFF, OFF, text=text, font=stage.font(13 if compact else 15, True), fill=INK, tags=tags)]
        if glyph: self.items.append(stage.create_image(OFF, OFF, anchor='nw', image=stage.photo('glyph-' + glyph + '-22'), tags=tags))
        for item in self.items:
            stage.tag_bind(item, '<Enter>', lambda _e: self.hovering(True)); stage.tag_bind(item, '<Leave>', lambda _e: self.hovering(False))
            stage.tag_bind(item, '<ButtonRelease-1>', lambda _e: self.pressed())
        stage.focusables.append(self)
    def enabled(self): return self.state != 'disabled'
    def height(self): return self.stage.pill_height(self.compact)
    def natural(self, width):
        st = self.stage
        return st.font(13 if self.compact else 15, True).measure(self.text) + st.unit(44 if self.compact else 56) + (st.unit(28) if self.glyph else 0)
    def place(self, x, y, width):
        self.x, self.y, self.w, self.h = x, y, width, self.height(); self.paint(); return self.h
    def paint(self):
        if not self.alive: return
        st = self.stage; h = self.h or self.height(); w = max(self.w, h)
        name = 'pill-' + ('primary-' if self.primary else '') + ('off-' if not self.enabled() else 'hover-' if self.hover else '') + str(h)
        m = st.meta['slices'][name]['margin']
        st.itemconfigure(self.items[0], image=st.nine(name, w + 2 * m, h + 2 * m)); st.coords(self.items[0], self.x - m, self.y - m)
        st.itemconfigure(self.items[1], image=st.nine('ring-' + str(h), w + 2 * m, h + 2 * m)); st.coords(self.items[1], self.x - m, self.y - m)
        label_x = self.x + w // 2 + (st.unit(14) if self.glyph else 0)
        st.coords(self.items[2], label_x, self.y + h // 2); st.itemconfigure(self.items[2], fill=INK if self.enabled() else FAINT)
        if self.glyph:
            text_w = st.font(13 if self.compact else 15, True).measure(self.text)
            st.coords(self.items[3], label_x - text_w // 2 - st.unit(30), self.y + h // 2 - st.photo('glyph-' + self.glyph + '-22').height() // 2)
        hidden = self.scrolls and self.y < st.top - 4
        for index, item in enumerate(self.items):
            st.itemconfigure(item, state='hidden' if hidden or (index == 1 and not self.has_focus) else 'normal')
    def hovering(self, value):
        self.hover = value
        if self.alive: self.stage.configure(cursor='hand2' if value and self.enabled() else ''); self.paint()
    def focused(self, value):
        self.has_focus = value
        if value: self.stage.focus_set()
        self.paint()
    def pressed(self):
        """A mouse press. The command runs once the canvas has finished delivering the click: a command may
        close the window (Shut down, the USB picker), and Tk aborts if a canvas is destroyed inside its own
        item binding. Other queued events may run first; click() re-checks that the control is still alive
        and enabled, and every command keeps its own guards."""
        if self.alive and self.enabled(): self.stage.after_idle(self.click)
    def click(self):
        if self.alive and self.enabled(): self.stage.focus_on(self); self.activate()
    def activate(self): return self.invoke()
    def invoke(self):
        if self.alive and self.enabled(): return self.command()
    def configure(self, **options):
        if not self.alive: return
        if 'command' in options: self.command = options['command']
        if 'state' in options: self.state = options['state']
        if 'text' in options:
            self.text = options['text']; self.stage.itemconfigure(self.items[2], text=self.text); self.stage.request_layout()
        self.paint()
    config = configure
    def cget(self, key): return {'text': self.text, 'state': self.state}[key]


class Check(Element):
    """A tick box with its sentence, bound to a Tk boolean. Mouse, Tab/Shift+Tab and Space/Enter all work.
    `name` is the fixed word the test-bench trace prints for it; it starts unticked unless its variable says otherwise."""
    shrinks = False
    gap = 12
    def __init__(self, stage, parent, text, variable, name):
        super().__init__(stage, parent)
        self.text, self.variable, self.name = text, variable, name
        self.state, self.hover, self.has_focus = 'normal', False, False
        tags = self.tags()
        self.items = [stage.create_image(OFF, OFF, anchor='nw', state='hidden', tags=tags),
                      stage.create_polygon(OFF, OFF, OFF, OFF, OFF, OFF, smooth=True, fill=FIELD, outline=SOFT, width=1, tags=tags),
                      stage.create_image(OFF, OFF, anchor='nw', image=stage.photo('glyph-check-18'), state='hidden', tags=tags),
                      stage.create_text(OFF, OFF, anchor='nw', text=text, font=stage.font(14), fill=INK, justify='left', tags=tags)]
        for item in self.items:
            stage.tag_bind(item, '<Enter>', lambda _e: self.hovering(True)); stage.tag_bind(item, '<Leave>', lambda _e: self.hovering(False))
            stage.tag_bind(item, '<ButtonRelease-1>', lambda _e: self.click())
        self._watch = variable.trace_add('write', lambda *_: self.paint())
        stage.focusables.append(self)
    def enabled(self): return self.state != 'disabled'
    def ticked(self):
        try: return bool(self.variable.get())
        except tk.TclError: return False
    def place(self, x, y, width):
        st = self.stage; pad, box = st.unit(8), st.unit(22)
        self.x, self.y, self.w = x, y, width
        left = x + pad + box + st.unit(12)
        st.itemconfigure(self.items[3], width=max(60, x + width - pad - left), state='normal')      # measured while visible
        st.coords(self.items[3], left, y + pad)
        label = st.bbox(self.items[3])
        self.h = max((label[3] - label[1]) if label else 0, box) + 2 * pad
        self.paint(); return self.h
    def paint(self):
        if not self.alive: return
        st = self.stage; pad, box = st.unit(8), st.unit(22)
        x1 = self.x + pad; y1 = self.y + pad + (st.font(14).metrics('linespace') - box) // 2; x2, y2, r = x1 + box, y1 + box, st.unit(6)
        st.coords(self.items[1], x1 + r, y1, x2 - r, y1, x2, y1, x2, y1 + r, x2, y2 - r, x2, y2, x2 - r, y2, x1 + r, y2, x1, y2, x1, y2 - r, x1, y1 + r, x1, y1)
        st.itemconfigure(self.items[1], outline=INK if self.has_focus or self.hover else SOFT if self.enabled() else FAINT, width=2 if self.has_focus else 1)
        st.itemconfigure(self.items[3], fill=INK if self.enabled() else FAINT)
        tick = st.photo('glyph-check-18')
        st.coords(self.items[2], x1 + (box - tick.width()) // 2, y1 + (box - tick.height()) // 2)
        if self.w > 0 and self.h > 0:
            st.itemconfigure(self.items[0], image=st.nine('active', self.w, self.h)); st.coords(self.items[0], self.x, self.y)
        hidden = self.scrolls and self.y < st.top - 4
        shown = (self.has_focus, True, self.ticked(), True)
        for item, visible in zip(self.items, shown): st.itemconfigure(item, state='normal' if visible and not hidden else 'hidden')
    def hovering(self, value):
        self.hover = value
        if self.alive: self.stage.configure(cursor='hand2' if value and self.enabled() else ''); self.paint()
    def focused(self, value):
        self.has_focus = value
        if value: self.stage.focus_set()
        self.paint()
    def click(self):
        if self.alive and self.enabled(): self.stage.focus_on(self); self.activate()
    def activate(self): return self.invoke()
    def invoke(self):
        if self.alive and self.enabled(): self.variable.set(not self.ticked())
    def configure(self, **options):
        if not self.alive: return
        if 'state' in options: self.state = options['state']
        self.paint()
    config = configure
    def cget(self, key): return {'text': self.text, 'state': self.state}[key]
    def destroy(self):
        if self.alive:
            try: self.variable.trace_remove('write', self._watch)
            except (tk.TclError, ValueError): pass
        super().destroy()


class RailButton(Button):
    """Icon over a short label, in the fixed side rail."""
    scrolls = False
    def __init__(self, stage, text, command, glyph):
        Element.__init__(self, stage, None)
        self.text, self.command, self.glyph, self.primary, self.compact = text, command, glyph, False, True
        self.state, self.hover, self.has_focus, self.selected = 'normal', False, False, False
        tags = ('shell',)
        self.items = [stage.create_image(OFF, OFF, anchor='nw', state='hidden', tags=tags),
                      stage.create_image(OFF, OFF, anchor='n', image=stage.photo('glyph-' + glyph + '-22'), tags=tags),
                      stage.create_text(OFF, OFF, anchor='n', text=text, font=stage.font(11, True), fill=SOFT, tags=tags)]
        for item in self.items:
            stage.tag_bind(item, '<Enter>', lambda _e: self.hovering(True)); stage.tag_bind(item, '<Leave>', lambda _e: self.hovering(False))
            stage.tag_bind(item, '<ButtonRelease-1>', lambda _e: self.pressed())
        stage.focusables.append(self)
    def place(self, x, y, width):
        self.x, self.y, self.w, self.h = x, y, width, self.stage.unit(64); self.paint(); return self.h
    def paint(self):
        if not self.alive: return
        st = self.stage
        lit = self.selected or self.hover or self.has_focus
        st.itemconfigure(self.items[0], image=st.nine('active' if self.selected or self.has_focus else 'row', self.w, self.h), state='normal' if lit else 'hidden')
        st.coords(self.items[0], self.x, self.y)
        st.coords(self.items[1], self.x + self.w // 2, self.y + st.unit(11)); st.coords(self.items[2], self.x + self.w // 2, self.y + st.unit(38))
        st.itemconfigure(self.items[2], fill=INK if self.selected else SOFT if self.enabled() else FAINT)
    def select(self, value): self.selected = value; self.paint()
    def configure(self, **options):
        options.pop('bg', None); options.pop('anchor', None); options.pop('padx', None)
        Button.configure(self, **options)
    config = configure


class Field(Element):
    """A text field: a dark glass well around a plain Tk entry."""
    shrinks = False
    gap = 14
    def __init__(self, stage, parent, variable, secret=True):
        super().__init__(stage, parent)
        self.secret, self.has_focus = secret, False
        self.entry = tk.Entry(stage, textvariable=variable, show='•' if secret else '', bg=FIELD, fg=INK, insertbackground=INK,
                              relief='flat', bd=0, highlightthickness=0, font=stage.font(17), disabledbackground=FIELD)
        tags = self.tags()
        self.items = [stage.create_image(OFF, OFF, anchor='nw', tags=tags), stage.create_window(OFF, OFF, anchor='nw', window=self.entry, tags=tags)]
        if secret:
            self.items.append(stage.create_image(OFF, OFF, anchor='nw', image=stage.photo('glyph-eye-22'), tags=tags))
            stage.tag_bind(self.items[2], '<ButtonRelease-1>', lambda _e: self.peek())
        self.entry.bind('<FocusIn>', lambda _e: self.entered()); self.entry.bind('<FocusOut>', lambda _e: self.left())
        self.entry.bind('<Tab>', lambda _e: stage.step(1))
        for key in ('<Shift-Tab>', '<ISO_Left_Tab>'):
            try: self.entry.bind(key, lambda _e: stage.step(-1))
            except tk.TclError: pass
        # Enter in a field does nothing, as in the original desktop: it neither runs an action nor moves on.
        # Signing, creating or restoring always needs its own button; Tab moves between controls.
        self.entry.bind('<Return>', lambda _e: 'break'); self.entry.bind('<KP_Enter>', lambda _e: 'break')
        stage.focusables.append(self)
    def enabled(self): return str(self.entry.cget('state')) != 'disabled'
    def peek(self):
        self.secret = not self.secret
        self.entry.configure(show='•' if self.secret else '')
        self.stage.itemconfigure(self.items[2], image=self.stage.photo('glyph-eye-22' if self.secret else 'glyph-eye-off-22'))
    def entered(self):
        self.has_focus = True
        if self.stage.current is not self:
            if self.stage.current is not None and self.stage.current.alive: self.stage.current.focused(False)
            self.stage.current = self
            if self.stage.on_focus: self.stage.on_focus()
        self.paint()
    def left(self): self.has_focus = False; self.paint()
    def focused(self, value):
        if value: self.entry.focus_set()
        else: self.has_focus = False; self.paint()
    def activate(self): return None
    def place(self, x, y, width):
        self.x, self.y, self.w, self.h = x, y, width, self.stage.unit(56); self.paint(); return self.h
    def paint(self):
        if not self.alive: return
        st = self.stage; pad = st.unit(20); eye = st.unit(40) if len(self.items) > 2 else 0
        st.itemconfigure(self.items[0], image=st.nine('field-focus' if self.has_focus else 'field', self.w, self.h)); st.coords(self.items[0], self.x, self.y)
        st.coords(self.items[1], self.x + pad, self.y + st.unit(12)); st.itemconfigure(self.items[1], width=max(40, self.w - 2 * pad - eye), height=self.h - st.unit(24))
        if eye:
            glyph = st.photo('glyph-eye-22').width()
            st.coords(self.items[2], self.x + self.w - pad - glyph, self.y + self.h // 2 - glyph // 2)
        self.show(not (self.y < st.top - 4))
    def destroy(self):
        entry = self.entry
        super().destroy()
        try: entry.destroy()
        except tk.TclError: pass


class Fixed(Element):
    """A shell item that never scrolls: a bar, a caption, a mark."""
    scrolls = False
    def __init__(self, stage, item): super().__init__(stage, None); self.items = [item]


def short_address(value):
    """0x1234…abcd for list rows. Review screens always show the full address."""
    value = str(value)
    return value[:6] + '…' + value[-4:] if len(value) > 14 else value


class GlassDesktop:
    """Shell and drawing helpers shared by the offline desktops.
    The host class provides: root, message (StringVar), buttons (list), generation, busy, show(), shutdown()."""

    NAVIGATION = [('Home', 'Home', 'home'), ('Requests', 'Requests', 'requests'), ('Wallet', 'Wallet', 'wallet'), ('Recovery', 'Back up', 'backup')]

    def build_glass(self, root, stage=None):
        root.configure(bg='#070A22')
        if stage is None:
            stage = Stage(root); stage.pack(fill='both', expand=True)
        self.stage, self.body = stage, stage.body
        self.build_shell()

    def build_shell(self):
        """Fixed chrome: a flat top strip (mark and name on the left, state on the right) and a slim icon rail.
        Content scrolls in the column between them."""
        st = self.stage; u = st.unit
        rail = st.create_image(0, 0, anchor='nw', tags=('shell',))
        mark = st.create_image(0, 0, anchor='nw', image=st.photo('logo-36'), tags=('shell',))
        name = st.create_text(0, 0, anchor='w', text='DriveKey', font=st.font(19, True), fill=INK, tags=('shell',))
        chip = st.create_image(0, 0, anchor='nw', tags=('shell',))
        offline = st.create_text(0, 0, anchor='center', text='●  Offline', font=st.font(13, True), fill=GOOD, tags=('shell',))
        status = st.create_text(0, 0, anchor='s', text=self.message.get(), font=st.font(12), fill=SOFT, justify='center', tags=('shell',))
        def announce(*_):
            try: st.itemconfigure(status, text=self.message.get())
            except tk.TclError: pass
        self.message.trace_add('write', announce)
        self.navigation = {}
        for section, label, glyph in self.NAVIGATION:
            button = RailButton(st, label, self.screen_free(lambda section=section: self.show(section)), glyph)
            self.navigation[section] = button; self.buttons.append(button)
        self.power = RailButton(st, 'Shut down', self.shutdown, 'power'); self.buttons.append(self.power)
        for number, section in enumerate(self.navigation, 1):
            self.root.bind('<Alt-Key-%d>' % number, lambda _e, section=section: self.show(section))
        def arrange(width, height):
            gap, strip, rail_w = u(16), u(60), u(84)
            m = st.meta['slices']['bar']['margin']; rail_y = strip + u(4)
            st.itemconfigure(rail, image=st.nine('bar', rail_w + 2 * m, height - rail_y - gap + 2 * m)); st.coords(rail, gap - m, rail_y - m)
            logo = st.photo('logo-36')
            st.coords(mark, gap + u(8), (strip - logo.height()) // 2); st.coords(name, gap + u(8) + logo.width() + u(10), strip // 2)
            chip_w, chip_h = u(104), u(34)
            st.itemconfigure(chip, image=st.nine('chip', chip_w, chip_h)); st.coords(chip, width - gap - chip_w, (strip - chip_h) // 2)
            st.coords(offline, width - gap - chip_w // 2, strip // 2)
            top = rail_y + u(10)
            for index, button in enumerate(self.navigation.values()):
                button.place(gap + u(8), top + index * u(70), rail_w - u(16))
            self.power.place(gap + u(8), height - gap - u(10) - u(64), rail_w - u(16))
            st.left, st.top, st.bottom_gap = gap * 2 + rail_w, strip + u(8), u(42)
            st.itemconfigure(status, width=width - st.left - u(60)); st.coords(status, st.left + (width - st.left) // 2, height - u(14))
        st.on_layout = arrange

    def screen_free(self, command):
        return lambda: None if self.busy else command()

    def screen_command(self, command):
        generation = self.generation
        return lambda: command() if generation == self.generation and not self.busy else None

    def mark_section(self, section):
        for name, button in self.navigation.items(): button.select(name == section)

    def text(self, parent, value, size=12, color=None, bold=False, mono=False):
        return Text(self.stage, parent, value, round(size * 1.2), color or SOFT, bold, mono)

    def card(self, title, subtitle=None, parent=None, **options):
        # Older panels pass presentation hints of the previous toolkit (icon names, accents): ignored here.
        card = Card(self.stage, parent or self.body, **{k: v for k, v in options.items() if k in ('kind', 'pad', 'centre', 'width')})
        if title: Text(self.stage, card, title, 20, INK, True)
        if subtitle: Text(self.stage, card, subtitle, 14, SOFT)
        return card

    def button(self, parent, title, command, primary=False, **options):
        button = Button(self.stage, parent, title, self.screen_command(command), primary,
                        **{k: v for k, v in options.items() if k in ('compact', 'glyph')})
        self.buttons.append(button); return button

    def line(self, parent, title, note='', action=None, command=None, primary=False, picture=None, mono=False):
        line = Line(self.stage, parent, title, note, picture, action, self.screen_command(command) if command else None, primary, mono)
        if line.button: self.buttons.append(line.button)
        return line

    def pair(self, parent, label, value, color=INK, mono=False):
        return Pair(self.stage, parent, label, value, color, mono)

    def picture(self, parent, name, badge=None):
        return Picture(self.stage, parent, name, badge)

    def entry(self, parent, title, variable):
        if title: self.text(parent, title)
        return Field(self.stage, parent, variable).entry

    def check(self, parent, label, variable, name):
        """A tick box. `name` is the fixed word the trace prints; like a button it is locked while the desktop is busy."""
        check = Check(self.stage, parent, label, variable, name)
        self.buttons.append(check); return check

    def group(self, parent):
        return Group(self.stage, parent)

    def clear(self, title, subtitle=''):
        self.generation += 1
        self.body.clear(); self.stage.scroll = 0; self.stage.first = None
        self.buttons = [button for button in self.buttons if button.alive]
        if title: Text(self.stage, self.body, title, 30, INK, True).gap = 6 if subtitle else 18
        if subtitle: Text(self.stage, self.body, subtitle, 14, SOFT).gap = 18
        generation = self.generation
        self.root.after_idle(lambda: self.focus_first() if generation == self.generation else None)

    def focus_first(self):
        """Keyboard starts on the screen's first field, or on the control the screen names (stage.first:
        a review starts on Details). It never starts on a button by default, so a stray Enter or Space
        cannot approve, recover, choose or navigate: a button needs Tab first."""
        st = self.stage
        try: st.layout()
        except tk.TclError: return
        order = [f for f in st.order() if f.scrolls]
        fields = [f for f in order if isinstance(f, Field)]
        target = st.first if st.first in order else fields[0] if fields else None
        st.focus_on(target)
        if target is None: st.focus_set()
        st.on_focus = self.trace
        # Draw the placed screen before reporting it, so the report never runs ahead of the pixels.
        try: st.update_idletasks()
        except tk.TclError: return
        self.shown = self.generation         # this screen has now been laid out and drawn
        self.trace()

    trace_enabled = False
    shown = -1

    def trace(self):
        """One line for the test bench: which screen is up and the order of its controls.
        Fixed interface words only. Never an amount, an address, a file name, a message or anything typed."""
        if not self.trace_enabled: return
        try:
            order = self.stage.order()
            names = ['<field>' if isinstance(f, Field) else getattr(f, 'name', None) or f.text for f in order]
            focus = order.index(self.stage.current) if self.stage.current in order else -1
            print('DRIVEKEY_UI ' + json.dumps({'screen': self.generation, 'mode': str(self.mode)[:80], 'busy': bool(self.busy), 'ready': self.shown == self.generation,
                                              'order': names, 'focus': focus}), flush=True)
        except (tk.TclError, ValueError, OSError):
            pass


def play_intro(stage, done):
    """Start-up: the flat brand mark turns into the liquid-glass mark (rendered frames from the brand film),
    fades out, and the interface opens from where the keyhole was.
    Every picture is opaque and sits on a black cover, so nothing is blended against the screen, and every step is
    timed by the clock: a slow display drops frames instead of slowing the animation down."""
    root = stage.winfo_toplevel(); root.update_idletasks()
    width, height = stage.winfo_width(), stage.winfo_height()
    info = stage.meta['intro']
    size = next((s for s in info['sizes'] if s <= min(width, height) * 0.58), info['sizes'][-1])
    cx, cy = width // 2, height // 2
    cover = stage.create_rectangle(0, 0, width, height, fill='#000000', outline='', tags=('overlay',))
    sprite = stage.create_image(cx, cy, tags=('overlay',))
    stage.tag_raise('overlay')
    frames = []                     # held here only while the intro plays, then released
    step = 1000.0 / info['fps']; at = []; clock = 0.0
    for n in range(info['frames']):
        at.append(clock); clock += step + (info['holdMs'] if n == info['hold'] else 0)
    total = clock

    def load(n=0):
        # A few pictures per turn, so the window keeps answering; the screen is already black.
        try:
            for index in range(n, min(n + 6, info['frames'])):
                frames.append(tk.PhotoImage(master=stage, file=str(ART / ('intro-%d-%02d.png' % (size, index)))))
        except tk.TclError:
            reveal(); return
        if len(frames) < info['frames']: stage.after(1, lambda: load(n + 6))
        else: play()

    def play():
        began = time.monotonic(); shown = [-1]
        def tick():
            now = (time.monotonic() - began) * 1000.0
            if now >= total: reveal(); return
            n = bisect.bisect_right(at, now) - 1
            if n != shown[0]:
                shown[0] = n; stage.itemconfigure(sprite, image=frames[n])
                stage.update_idletasks()                     # draw this picture before choosing the next one
                now = (time.monotonic() - began) * 1000.0
            due = at[n + 1] if n + 1 < len(at) else total
            stage.after(max(1, int(due - now)), tick)
        tick()

    def reveal():
        stage.delete(sprite); frames.clear()
        done()                                              # the interface is built under the black cover
        stage.tag_raise('overlay')
        stage.after(160, iris)

    def iris():
        # The cover opens as a growing round hole centred on the keyhole. One opaque shape, no blending.
        kx = cx + (info['keyhole'][0] - 0.5) * size; ky = cy + (info['keyhole'][1] - 0.5) * size
        reach = math.hypot(max(kx, width - kx), max(ky, height - ky)) + 8
        first = size * 0.02; span = 480.0
        ring = stage.create_polygon(0, 0, 0, 0, 0, 0, fill='#000000', outline='', tags=('overlay',))
        stage.delete(cover)
        began = time.monotonic()
        def tick():
            p = (time.monotonic() - began) * 1000.0 / span
            if p >= 1.0:
                stage.delete('overlay'); return
            r = first + (reach - first) * p ** 2.4
            points = [0, ky, 0, 0, width, 0, width, height, 0, height, 0, ky]
            for i in range(49):
                a = math.pi + 2 * math.pi * i / 48
                points += [kx + r * math.cos(a), ky + r * math.sin(a)]
            stage.coords(ring, *points); stage.tag_raise('overlay')
            stage.update_idletasks()
            stage.after(12, tick)
        tick()

    load()
