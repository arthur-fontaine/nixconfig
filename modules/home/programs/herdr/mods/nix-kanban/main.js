// The kanban: cards that start as Pi threads, each in a worktree of its project, through the
// herdr-threads daemon (modules/home/programs/herdr/threads, its local API on 127.0.0.1:7742).
// One mod, two dialogs, by props (nix-sidebar opens the dialogs):
//   { edit, column, project }  the card dialog (edit: a card id, or null for a new card; project: its key, picked)
//   { quick: true }    the quick-thread composer: a question, no project, started at once
//   { settings: true } MCP on/off, pairing code, paired agents, scheduler limits
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { theme, settings, run, props, openOverlay, closeOverlay, notify, pickFolder, exec, appHome } from "herdr";
import { KNOWN_EXCLUSIVE, factorsDraft, factorsEdits, resourceName, apiBase, fileSize, isImage, pickedPaths, pastedName, COLUMNS, PRIORITIES, columnColor, ago, livePending, spacedCode, parseNumber, waitLabels } from "./model.js";
import { tipText } from "../_lib/tip.js";

const ICON = (n) => `mods/nix-head/icons/${n}.svg`;
// An image attachment's thumbnail height in the card dialog.
const THUMB = 64;
// $1 the image, $2 its preview, $3 convert (a PNG at most 240 px) or copy (an SVG). Prints "width height".
const PREVIEW = `mkdir -p "$(dirname "$2")" || exit 1
if [ "$3" = copy ]; then cp "$1" "$2" || exit 1; echo "1 1"; exit 0; fi
sips -s format png -Z 240 "$1" --out "$2" >/dev/null 2>&1 || exit 1
sips -g pixelWidth -g pixelHeight "$2" | awk '/pixelWidth/ { w = $2 } /pixelHeight/ { h = $2 } END { print w, h }'`;
// The clipboard's image written to the path given after the script: "ok", or "none".
const PASTE = [
  "on run argv",
  "try",
  "set png to the clipboard as «class PNGf»",
  "on error",
  'return "none"',
  "end try",
  "set f to open for access (POSIX file (item 1 of argv)) with write permission",
  "set eof f to 0",
  "write png to f",
  "close access f",
  'return "ok"',
  "end run",
];
// The system's file picker, several files at once: one POSIX path a line.
const PICK = [
  "activate",
  'set picked to choose file with prompt "Attach to the card" with multiple selections allowed',
  'set out to ""',
  "repeat with f in picked",
  "set out to out & POSIX path of f & linefeed",
  "end repeat",
  "return out",
];

async function api(base, method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = await r.json();
  if (!r.ok) throw new Error(out?.error ?? `HTTP ${r.status}`);
  return out;
}

export default class Kanban extends View {
  init(_props, cx) {
    const p = props() ?? {};
    // A test daemon's port; every dialog this copy opens is given it too.
    this.port = p.port ?? null;
    this.base = apiBase(this.port);
    // The sidebar's gestures, capture and pairing toast are nix-sidebar's: this mod is the dialogs (and the board tab).
    this.mode = p.settings ? "settings" : p.quick ? "quick" : "edit";
    this.state = null;
    this.offline = false;
    this.version = 0;
    this.error = null;
    if (this.mode === "edit") this.initEditor(p);
    if (this.mode === "quick") this.initQuick();
    if (this.mode === "settings") this.fields = null;
    cx.spawn(async (cx) => this.poll(cx));
  }

  // The daemon's long poll: an answer as soon as anything changes, else every 25 s.
  async poll(cx) {
    for (;;) {
      try {
        const s = await api(this.base, "GET", `/state?since=${this.version}`);
        this.state = s;
        this.version = s.version;
        this.offline = false;
        this.react(s, cx);
      } catch {
        this.offline = true;
        this.version = 0;
        cx.notify();
        await new Promise((r) => cx.timer.after(3000, r));
        continue;
      }
      cx.notify();
    }
  }

  react(s, cx) {
    if (this.mode === "edit" && !this.loaded) this.fillEditor(s, cx);
    if (this.mode === "settings" && !this.fields) this.fillSettings(s);
    const pending = livePending(s.pairing.pending);
    // Redraw when the code expires.
    if (pending[0]) cx.timer.after(Math.max(500, pending[0].expiresAt - Date.now() + 200), (cx) => cx.notify());
  }

  act(cx, method, path, body, then) {
    cx.spawn(async (cx) => {
      try {
        const out = await api(this.base, method, path, body);
        this.error = null;
        then?.(out, cx);
      } catch (e) {
        this.error = e.message;
        notify({ title: "Kanban", body: e.message, level: "error" });
      }
      cx.notify();
    });
  }

  withPort(p) { return this.port ? { ...p, port: this.port } : p; }
  openCard(id, column = "backlog") { openOverlay({ mod: "nix-kanban", kind: "dialog", width: 600, height: 760, props: this.withPort({ edit: id, column }) }); }
  openSettings() { openOverlay({ mod: "nix-kanban", kind: "dialog", width: 540, height: 660, props: this.withPort({ settings: true }) }); }

  // ---- Small parts, in the nix-* mods' vocabulary ----

  iconButton(id, icon, tip, action, t, { size = 24, iconSize = 13, color } = {}) {
    return div().id(id).size(size).flex_none().rounded(6).flex().items_center().justify_center().text_color(color ?? t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.bg(t.selected)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(ICON(icon)).size(iconSize));
  }

  button(id, label, action, t, { primary = false, danger = false, disabled = false } = {}) {
    return div().id(id).h(28).px(12).flex_none().rounded(6).flex().items_center().justify_center().text_size(12.5).font_medium()
      .when(primary, (e) => e.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (e) => e.border_1().border_color(t.input).text_color(danger ? t.blocked : t.foreground))
      .when(disabled, (e) => e.opacity(0.45))
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => (primary ? s.opacity(0.9) : s.bg(t.hover))).active((s) => s.opacity(0.8))
        .on_click((_e, cx) => action(cx)))
      .child(label);
  }

  // Priority as a signal: one to four rising bars, the urgent one in the attention color.
  segmented(id, options, value, onPick, t) {
    return h_flex().p(2).gap(2).rounded(7).bg(t.raised).children(options.map(([v, label]) =>
      div().id(`${id}-${v}`).h(24).px(10).rounded(5).flex().items_center().text_size(12).cursor_pointer()
        .when(v === value, (e) => e.bg(t.background).text_color(t.foreground).font_medium().border_1().border_color(t.border))
        .when(v !== value, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => { onPick(v); cx.notify(); })
        .child(label)));
  }

  offlineNote(t) {
    return v_flex().gap(4).px(10).py(8)
      .child(div().text_size(12).text_color(t.muted).child("The kanban daemon isn't answering."))
      .child(div().text_size(11).text_color(t.dim).child("It runs as the herdr-threads launchd agent; its log is ~/Library/Logs/herdr-threads.log."));
  }

  // The one large type in the kanban: a code read aloud to a remote agent.
  pairingBanner(p, t, compact) {
    const left = Math.max(0, Math.ceil((p.expiresAt - Date.now()) / 60000));
    return v_flex().id("pairing").gap(2).px(compact ? 10 : 14).py(compact ? 8 : 12).rounded(8).bg(t.raised).border_1().border_color(t.accent)
      .cursor_pointer().on_click(() => this.openSettings())
      .child(div().text_size(11).text_color(t.muted).child(`${p.client} asks to pair`))
      .child(div().text_size(compact ? 22 : 30).font_semibold().text_color(t.foreground).font_family("JetBrains Mono").child(spacedCode(p.code)))
      .child(div().text_size(11).text_color(t.dim).child(`Give it this code. Expires in ${left <= 1 ? "under a minute" : `${left} min`}.`));
  }

  initEditor(p) {
    this.cardId = p.edit ?? null;
    this.title = InputState.new({ placeholder: "What should be done" });
    // Sized by rows only: the textarea scrolls as if it shows `rows` lines, so a fixed h() under
    // that clips the last lines out of reach.
    this.prompt = TextareaState.new({ placeholder: "Details for the thread: context, where to look, what done means", rows: 7 });
    this.prompt.set_soft_wrap(true);
    // ⌘V with no text on the clipboard: maybe a screenshot.
    this.prompt.on("paste_other", (_e, cx) => this.pasteImage(cx));
    this.title.on("paste_other", (_e, cx) => this.pasteImage(cx));
    // The card's attachments as the dialog has them: those it had, then those staged here
    // (pasted, dropped, picked), which the daemon throws away unless the card is saved.
    this.files = [];
    this.staged = new Set();
    this.copying = 0;
    this.token = Math.random().toString(36).slice(2, 8);
    this.project = p.project ?? null;
    this.priority = 1;
    this.column = p.column === "backlog" ? "backlog" : "todo";
    // What the card needs: what the fields showed when filled (`sized`), to send only what changed.
    this.ram = InputState.new({ placeholder: "0" });
    this.exclusive = [];
    this.sized = null;
    this.adding = false;
    this.other = InputState.new({ placeholder: "another…" });
    this.other.on("submit", (_e, cx) => this.addOther(cx));
    this.loaded = this.cardId === null;
  }

  // The quick-thread composer: one field; Ask sends it and the daemon starts the thread at once.
  initQuick() {
    this.question = TextareaState.new({ placeholder: "Ask anything: no project, no worktree, just a conversation", rows: 5 });
    this.question.set_soft_wrap(true);
  }

  ask(cx) {
    const prompt = this.question.value().trim();
    if (!prompt) { this.error = "Write a question first."; cx.notify(); return; }
    this.act(cx, "POST", "/quick", { prompt }, () => this.closeDialog());
  }

  renderQuick(t) {
    const frame = (el) => el.px(10).rounded(6).border_1().border_color(t.input).bg(t.background).text_color(t.foreground);
    return v_flex().id("quick").size_full().p(18).gap(12).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().text_size(15).font_semibold().child("Quick thread"))
        .child(div().text_size(11).text_color(t.dim).child("cleared after 3 days answered, unless kept")))
      .child(frame(Textarea.new(this.question).py(8).text_size(12.5)))
      .when(Boolean(this.error), (e) => e.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1())
        .child(this.button("cancel", "Cancel", () => this.closeDialog(), t))
        .child(this.button("ask", "Ask", (cx) => this.ask(cx), t, { primary: true, disabled: !this.state })));
  }

  fillEditor(s, cx) {
    this.loaded = true;
    const c = s.cards.find((x) => x.id === this.cardId);
    if (!c) return;
    this.title.set_value(c.title);
    this.prompt.set_value(c.prompt);
    this.project = c.project;
    this.priority = c.priority;
    this.column = c.column;
    this.files = (c.attachments ?? []).map((a) => ({ ...a }));
    this.fillFactors(c);
    cx.spawn(async (cx) => {
      for (const f of this.files) await this.preview(f);
      cx.notify();
    });
  }

  // ---- What the card needs ----

  fillFactors(c) {
    this.sized = factorsDraft(c);
    this.ram.set_value(this.sized.ram);
    this.exclusive = [...this.sized.exclusive];
  }

  draftNow() { return { ram: this.ram.value(), exclusive: this.exclusive }; }

  addResource(name, cx) {
    if (!this.exclusive.includes(name)) this.exclusive = [...this.exclusive, name];
    this.adding = false;
    this.error = null;
    cx.notify();
  }

  addOther(cx) {
    const text = this.other.value().trim();
    if (!text) return;
    const name = resourceName(text);
    if (!name) { this.error = "A resource is a short name: letters, digits and dashes."; cx.notify(); return; }
    this.other.set_value("");
    this.addResource(name, cx);
  }

  factorsSection(c, t) {
    const small = (state, w) => Input.new(state).w(w).h(28).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5);
    const unit = (text) => div().text_size(11.5).text_color(t.dim).child(text);
    const resource = (x) => h_flex().id(`ex-${x}`).h(24).pl(8).pr(3).gap(4).flex_none().items_center().rounded(5).bg(t.raised).text_size(11.5)
      .child(x)
      .child(div().id(`ex-rm-${x}`).size(18).rounded(9).flex().items_center().justify_center().text_color(t.muted).cursor_pointer().tooltip(`Remove ${x}`)
        .hover((h) => h.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.exclusive = this.exclusive.filter((y) => y !== x); cx.notify(); })
        .child(svg(ICON("x")).size(10)));
    const suggest = (x) => div().id(`ex-add-${x}`).h(24).px(8).flex_none().flex().items_center().rounded(5).border_1().border_color(t.border)
      .text_size(11.5).text_color(t.muted).cursor_pointer().hover((h) => h.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => this.addResource(x, cx)).child(x);
    const missing = KNOWN_EXCLUSIVE.filter((x) => !this.exclusive.includes(x));
    return v_flex().gap(8)
      .child(div().text_size(12).font_medium().text_color(t.muted).child("Needs"))
      .child(h_flex().gap(8).items_center()
        .child(small(this.ram, 60)).child(unit("GB of RAM")))
      .child(h_flex().id("exclusive").gap(6).items_center().flex_wrap()
        .child(div().text_size(11.5).text_color(t.dim).tooltip("Only one running card may hold each").child("Holds"))
        .children(this.exclusive.map(resource))
        .when(!this.exclusive.length, (e) => e.child(div().text_size(11.5).text_color(t.dim).child("no exclusive resource")))
        .when(!this.adding, (e) => e.child(h_flex().id("ex-add").h(24).px(7).gap(4).flex_none().items_center().rounded(5).text_size(11.5).text_color(t.muted)
          .cursor_pointer().hover((h) => h.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.adding = true; cx.notify(); })
          .child(svg(ICON("plus")).size(11)).child("Add"))))
      .when(this.adding, (e) => e.child(v_flex().id("ex-menu").gap(6).p(6).rounded(6).border_1().border_color(t.border).bg(t.background)
        .when(missing.length > 0, (e) => e.child(h_flex().gap(6).items_center().flex_wrap().children(missing.map(suggest))))
        .child(h_flex().gap(6).items_center()
          .child(Input.new(this.other).flex_1().h(28).px(8).items_center().rounded(5).border_1().border_color(t.input).text_size(11.5))
          .child(this.button("ex-other", "Add", (cx) => this.addOther(cx), t))
          .child(this.iconButton("ex-close", "x", "Close", (cx) => { this.adding = false; cx.notify(); }, t)))))
      // Its own full-width line: a text in a wrapping row keeps its one-line width and is cut.
      .when(Boolean(c.factors?.notes), (e) => e.child(div().w_full().text_size(11).text_color(t.dim).child(c.factors.notes)));
  }

  // ---- Attachments ----

  // Herdr's image() reads only under its own folder: a small PNG copy goes there, sized
  // so the thumbnail keeps the picture's shape.
  async preview(f) {
    if (!isImage(f) || f.preview) return;
    const svg = /\.svg$/i.test(f.name);
    const rel = `data/nix-kanban/previews/${f.id}-${this.token}.${svg ? "svg" : "png"}`;
    try {
      const r = await exec("sh", ["-c", PREVIEW, "sh", f.path, `${appHome()}/${rel}`, svg ? "copy" : "convert"]);
      if (r.code !== 0) return;
      const [w, h] = r.stdout.trim().split(" ").map(Number);
      f.preview = rel;
      f.aspect = w > 0 && h > 0 ? w / h : 1;
    } catch {}
  }

  // Copies files in through the daemon, one at a time, each shown as soon as it's there.
  async attach(cx, items) {
    this.copying += items.length;
    cx.notify();
    for (const { path, name } of items) {
      try {
        const a = await api(this.base, "POST", "/attachments", { path, name });
        this.staged.add(a.id);
        this.files.push(a);
        this.error = null;
        await this.preview(a);
      } catch (e) {
        this.error = e.message;
      }
      this.copying--;
      cx.notify();
    }
  }

  pasteImage(cx) {
    cx.spawn(async (cx) => {
      const tmp = `/tmp/nix-kanban-paste-${this.token}-${Date.now()}.png`;
      const r = await exec("osascript", [...PASTE.flatMap((l) => ["-e", l]), tmp]).catch(() => null);
      if (r?.stdout.trim() !== "ok") {
        notify({ title: "Kanban", body: "The clipboard holds no image to attach.", level: "info" });
        return;
      }
      await this.attach(cx, [{ path: tmp, name: pastedName() }]);
      await exec("rm", ["-f", tmp]).catch(() => {});
    });
  }

  pickFiles(cx) {
    cx.spawn(async (cx) => {
      // The picker waits on the person: up to Herdr's 10 minutes. Cancel is code 1 (-128).
      const r = await exec("osascript", PICK.flatMap((l) => ["-e", l]), { timeout: 600_000 }).catch(() => null);
      if (r?.code === 0) await this.attach(cx, pickedPaths(r.stdout).map((path) => ({ path })));
    });
  }

  removeFile(f, cx) {
    this.files = this.files.filter((x) => x.id !== f.id);
    // A staged file goes now; one the card had goes when the card is saved.
    if (this.staged.delete(f.id)) api(this.base, "DELETE", `/attachments/${f.id}`).catch(() => {});
    if (f.preview) exec("rm", ["-f", `${appHome()}/${f.preview}`]).catch(() => {});
    cx.notify();
  }

  // The dialog's end (Save, Cancel, Esc): staged files not saved and every preview go.
  async close() {
    if (this.mode !== "edit") return;
    const previews = this.files.filter((f) => f.preview).map((f) => `${appHome()}/${f.preview}`);
    await Promise.all([
      ...[...this.staged].map((id) => api(this.base, "DELETE", `/attachments/${id}`).catch(() => {})),
      previews.length ? exec("rm", ["-f", ...previews]).catch(() => {}) : null,
    ]);
  }

  attachments(t) {
    const remove = (f) => div().id(`rm-${f.id}`).size(18).flex_none().rounded(9).flex().items_center().justify_center()
      .bg(t.popover).border_1().border_color(t.border).text_color(t.muted).cursor_pointer().tooltip("Remove")
      .hover((x) => x.text_color(t.foreground).bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); this.removeFile(f, cx); })
      .child(svg(ICON("x")).size(10));
    const thumb = (f) => {
      const w = Math.round(Math.max(40, Math.min(144, THUMB * (f.aspect ?? 1))));
      return div().id(`att-${f.id}`).relative().w(w).h(THUMB).flex_none().rounded(6).overflow_hidden().border_1().border_color(t.border).bg(t.raised)
        .tooltip(`${f.name} · ${fileSize(f.size)}`)
        .when(Boolean(f.preview), (e) => e.child(image(f.preview).w(w).h(THUMB)))
        .child(div().absolute().top(3).right(3).child(remove(f)));
    };
    const chip = (f) => h_flex().id(`att-${f.id}`).h(30).pl(8).pr(5).gap(6).flex_none().items_center().rounded(6).border_1().border_color(t.border).bg(t.raised)
      .tooltip(f.name)
      .child(svg(ICON("file")).size(13).flex_none().text_color(t.muted))
      .child(div().max_w(180).truncate().text_size(12).child(f.name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(fileSize(f.size)))
      .child(remove(f));
    const pick = h_flex().id("attach").h(30).px(10).gap(6).flex_none().items_center().rounded(6).border_1().border_color(t.input)
      .text_size(12).text_color(t.muted).cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => this.pickFiles(cx))
      .child(svg(ICON("paperclip")).size(13).flex_none()).child("Attach files");
    // Images first, as a row of thumbnails; the other files as chips; the button last.
    const images = this.files.filter((f) => isImage(f) && f.preview), others = this.files.filter((f) => !(isImage(f) && f.preview));
    return h_flex().id("attachments").flex_wrap().gap(8).items_end()
      .children(images.map(thumb))
      .children(others.map(chip))
      .when(this.copying > 0, (e) => e.child(h_flex().h(30).px(8).gap(6).items_center().text_size(11.5).text_color(t.dim)
        .child(svg(ICON("loader")).size(12).spin(900)).child("copying…")))
      .child(pick)
      .when(!this.files.length && !this.copying, (e) => e.child(div().h(30).flex().items_center().text_size(11.5).text_color(t.dim)
        .child("or paste a screenshot, or drop files here")));
  }

  // Not `close`: that name is the View's teardown hook.
  closeDialog() { closeOverlay(props().overlay); }

  save(cx) {
    const body = { title: this.title.value().trim(), prompt: this.prompt.value(), project: this.project, priority: this.priority,
      attachments: this.files.map((f) => f.id) };
    if (!body.title) { this.error = "A card needs a title."; cx.notify(); return; }
    if (this.cardId && this.sized) {
      const e = factorsEdits(this.draftNow(), this.sized);
      if (e.error) { this.error = e.error; cx.notify(); return; }
      Object.assign(body, e.body);
    }
    // Saved, the card owns its staged files: closing mustn't throw them away.
    const done = () => { this.staged.clear(); this.closeDialog(); };
    if (this.cardId) this.act(cx, "PATCH", `/cards/${this.cardId}`, body, done);
    else this.act(cx, "POST", "/cards", { ...body, column: this.column }, done);
  }

  renderEditor(t) {
    const s = this.state;
    const c = s?.cards.find((x) => x.id === this.cardId) ?? null;
    const field = (label, child, hint) => v_flex().gap(6)
      .child(h_flex().gap(8).child(div().text_size(12).font_medium().text_color(t.muted).child(label)).when(Boolean(hint), (e) => e.child(div().text_size(11).text_color(t.dim).child(hint))))
      .child(child);
    const frame = (el) => el.px(10).rounded(6).border_1().border_color(t.input).bg(t.background).text_color(t.foreground);
    const projects = s?.projects ?? [];
    return v_flex().id("editor").size_full().p(18).gap(14).bg(t.popover).text_size(13).text_color(t.foreground)
      // Files from Finder, anywhere on the dialog.
      .on_drop((e, cx) => { if (e.paths?.length) cx.spawn(async (cx) => this.attach(cx, e.paths.map((path) => ({ path })))); })
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().text_size(15).font_semibold().child(c ? `${c.id} · ${COLUMNS.find((x) => x.id === c.column).name}` : "New card"))
        .when(Boolean(c), (e) => e.child(div().text_size(11).text_color(t.dim).child(`created ${ago(c.createdAt)} ago`))))
      // Scrolls between the header and the buttons, so long notes or a long review never push the buttons out.
      .child(v_flex().id("editor-body").flex_1().min_h(0).gap(14).pr(12).overflow_y_scrollbar()
      .child(field("Title", frame(Input.new(this.title).h(32).items_center().text_size(13))))
      .child(v_flex().gap(8)
        .child(field("Prompt", frame(Textarea.new(this.prompt).py(8).text_size(12.5))))
        .child(this.attachments(t)))
      .child(field("Project", v_flex().id("projects").h(118).rounded(6).border_1().border_color(t.border).bg(t.background).p(4).overflow_y_scrollbar()
        .children(projects.map((p) => h_flex().id(`p-${p.key}`).h(26).px(8).gap(8).items_center().rounded(5).cursor_pointer()
          .when(this.project === p.key, (e) => e.bg(t.selected))
          .when(this.project !== p.key, (e) => e.hover((x) => x.bg(t.hover)))
          .on_click((_e, cx) => { this.project = p.key; cx.notify(); })
          .child(svg(ICON("folder")).size(12).flex_none().text_color(t.muted))
          .child(div().flex_none().text_size(12.5).child(p.name))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.root))
          .when(this.project === p.key, (e) => e.child(svg(ICON("check")).size(12).flex_none().text_color(t.accent)))))
        .child(h_flex().id("add-repo").h(26).px(8).gap(8).items_center().rounded(5).cursor_pointer().text_color(t.muted)
          .hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => cx.spawn(async (cx) => {
            const folder = await pickFolder({ prompt: "Add repo" });
            if (folder) this.act(cx, "POST", "/projects", { folder }, (p) => { this.project = p.key; });
          }))
          .child(svg(ICON("folder-plus")).size(12).flex_none()).child(div().text_size(12.5).child("Add a repo…"))), "its thread works in a worktree of it"))
      .child(h_flex().gap(18).items_end()
        .child(field("Priority", this.segmented("prio", PRIORITIES.map((n, i) => [i, n]), this.priority, (v) => { this.priority = v; }, t)))
        .when(!c, (e) => e.child(field("Start", this.segmented("col", [["todo", "As soon as possible"], ["backlog", "Keep as an idea"]], this.column, (v) => { this.column = v; }, t)))))
      .when(Boolean(c), (e) => e.child(this.factorsSection(c, t)))
      .when(Boolean(c?.review), (e) => e.child(div().pl(8).border_l(2).border_color(columnColor(t, "review")).text_size(12).child(c.review)))
      .when(Boolean(this.error), (e) => e.child(div().text_size(12).text_color(t.blocked).child(this.error))))
      .child(h_flex().gap(8).items_center()
        .when(Boolean(c), (e) => e.child(this.button("delete", "Delete", (cx) => this.act(cx, "DELETE", `/cards/${c.id}`, undefined, () => this.closeDialog()), t, { danger: true })))
        .child(div().flex_1())
        .child(this.button("cancel", "Cancel", () => this.closeDialog(), t))
        .child(this.button("save", c ? "Save" : "Create card", (cx) => this.save(cx), t, { primary: true, disabled: !s || this.copying > 0 })));
  }

  // ---- Settings ----

  fillSettings(s) {
    const st = s.settings;
    this.fields = {
      minFreeRamGB: InputState.new({ value: String(st.minFreeRamGB) }),
    };
  }

  saveLimits(cx) {
    const f = this.fields;
    const v = {
      minFreeRamGB: parseNumber(f.minFreeRamGB.value()),
    };
    const bad = Object.entries(v).find(([, x]) => x === null);
    if (bad) { this.error = "Each limit is a number."; cx.notify(); return; }
    this.act(cx, "PATCH", "/settings", v, () => { this.saved = Date.now(); });
  }

  renderSettings(t) {
    const s = this.state;
    const root = v_flex().id("settings").size_full().p(18).gap(16).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().child("Kanban settings"));
    if (this.offline) return root.child(this.offlineNote(t));
    if (!s || !this.fields) return root;
    const on = s.settings.mcpEnabled;
    const pending = livePending(s.pairing.pending);
    const section = (title, ...children) => v_flex().gap(8).child(div().text_size(12).font_medium().text_color(t.muted).child(title)).children(children);
    const toggle = div().id("mcp-toggle").w(34).h(20).flex_none().rounded(10).p(2).cursor_pointer().bg(on ? t.accent : t.input)
      .flex().items_center().when(on, (e) => e.justify_end())
      .on_click((_e, cx) => this.act(cx, "PATCH", "/settings", { mcpEnabled: !on }))
      .child(div().size(16).rounded(8).bg(t.background));
    const mcpLine = s.mcp?.error ? `Couldn't open port ${s.mcp.port}: ${s.mcp.error}`
      : s.mcp?.listening ? `Listening on port ${s.mcp.port} at /mcp, announced on the network as “Herdr Kanban”.`
      : "Off: no port is open and nothing is announced.";
    const limit = (key, label, hint) => v_flex().gap(4).flex_1().min_w(0)
      .child(div().text_size(12).text_color(t.foreground).child(label))
      .child(Input.new(this.fields[key]).h(30).px(10).items_center().rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5))
      .child(div().text_size(11).text_color(t.dim).child(hint));
    return root
      .child(section("Remote agents",
        h_flex().gap(12).items_center()
          .child(v_flex().flex_1().gap(2)
            .child(div().child("Let agents on the network use the kanban"))
            .child(div().text_size(11.5).text_color(s.mcp?.error ? t.blocked : t.dim).child(mcpLine)))
          .child(toggle),
        ...(pending.length ? [this.pairingBanner(pending[0], t, false)] : []),
        v_flex().gap(2).rounded(6).border_1().border_color(t.border).p(4)
          .children(s.pairing.clients.map((c) => h_flex().h(34).px(8).gap(10).items_center()
            .child(svg(ICON("user")).size(13).text_color(t.muted).flex_none())
            .child(v_flex().flex_1().min_w(0)
              .child(div().truncate().text_size(12.5).child(c.name))
              .child(div().text_size(11).text_color(t.dim).child(`paired ${ago(c.createdAt)} ago${c.lastUsedAt ? `, last seen ${ago(c.lastUsedAt)} ago` : ", not used yet"}`)))
            .child(this.button(`revoke-${c.id}`, "Revoke", (cx) => this.act(cx, "DELETE", `/clients/${c.id}`), t, { danger: true }))))
          .when(!s.pairing.clients.length, (e) => e.child(div().px(8).py(8).text_size(12).text_color(t.dim)
            .child("No agent is paired. An agent asks with pair_start; its code shows here and in a notification.")))))
      .child(section("When To-do cards start",
        h_flex().gap(12)
          .child(limit("minFreeRamGB", "Free RAM to keep (GB)", "plus what a card needs"))))
      .when(Boolean(this.error), (e) => e.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .when(Boolean(this.saved) && Date.now() - this.saved < 4000, (e) => e.child(div().text_size(11.5).text_color(t.dim).child("Limits saved.")))
        .child(div().flex_1())
        .child(this.button("close", "Close", () => this.closeDialog(), t))
        .child(this.button("save-limits", "Save limits", (cx) => this.saveLimits(cx), t, { primary: true })));
  }

  render() {
    const t = theme();
    return this.mode === "settings" ? this.renderSettings(t) : this.mode === "quick" ? this.renderQuick(t) : this.renderEditor(t);
  }
}
