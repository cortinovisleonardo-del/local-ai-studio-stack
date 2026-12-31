// SL Multitasker: "Use on your phone" in Prefs. Turns phone access on and off and links phones; phone.py does the work.
(() => {
  "use strict";
  const $ = id => document.getElementById(id), box = $("phone-box"), body = $("phone-body");
  const helper = (path, data) => window.SLMultitaskerModels.helper(path, data);
  const esc = s => window.SLMultitaskerMarkdown.esc(s);
  let info = null, link = null, error = "", timer = 0, qr = null;

  const square = text => {
    const q = window.qrcode(0, "M");
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  };

  function show() {
    const i = info, on = i?.on && i.serving;
    let html = "";
    if (!i) html = `<p class="dim">${error ? "" : "Looking for Tailscale…"}</p>`;
    else if (i.tailscale === "missing") html = `<p>This needs Tailscale, a free app that connects your own devices privately, even when you're away from home. Install it on this PC and on your phone, and sign in to the same account on both.</p>
      <div class="row"><a class="src-ext-link" href="https://tailscale.com/download" target="_blank" rel="noopener">Get Tailscale</a><span class="grow"></span><button type="button" data-do="check">Check again</button></div>`;
    else if (i.tailscale !== "ready") html = `<p>Tailscale is installed but not connected. Open it on this PC and sign in.</p><div class="row"><span class="grow"></span><button type="button" data-do="check">Check again</button></div>`;
    else if (!on) html = `<p>${i.approve ? "Tailscale asks you once to allow this. Open its page, allow HTTPS, then come back and click Turn on." : "Your phone can then chat with your models, make pictures and show what your PC is doing. It can't open your files, code or settings."}</p>
      <p class="dim">Only phones that you link here get in, and only through your own Tailscale account. Tailscale's certificate puts this PC's Tailscale name in a public list, so rename the PC in Tailscale first if its name is private.</p>
      <div class="row">${i.approve ? `<a class="src-ext-link" href="${esc(i.approve)}" target="_blank" rel="noopener">Open Tailscale's page</a>` : ""}<span class="grow"></span><button type="button" class="main-btn" data-do="on">Turn on</button></div>`;
    else {
      html = link ? `<div class="phone-link"><div role="img" aria-label="Square code with the link for your phone">${link.svg}</div><div><p>With Tailscale on, point your phone's camera at the code.</p><p class="dim">Or open <b>${esc(i.url)}</b> and type:</p><p class="phone-code mono">${esc(link.code.slice(0, 4))} ${esc(link.code.slice(4))}</p><p class="dim">Works once, for 10 minutes.</p></div></div>`
        : `<div class="row"><span class="grow">Phone access is on. Your PC has to be awake with the app open.</span><button type="button" class="main-btn" data-do="link">Link a phone</button></div>`;
      html += i.devices.length ? `<div class="phone-list">${i.devices.map(d => `<div class="row"><span class="grow">${esc(d.name)} <span class="dim">linked ${esc(new Date(d.added * 1000).toLocaleDateString())}</span></span><button type="button" class="quiet danger" data-forget="${esc(d.id)}">Remove</button></div>`).join("")}</div>` : "";
      html += `<div class="row"><span class="grow"></span><button type="button" class="quiet danger" data-do="off">Turn off phone access</button></div>`;
    }
    body.innerHTML = html + (error ? `<p class="phone-error" role="alert">${esc(error)}</p>` : "");
  }

  async function run(path, data) {
    error = "";
    body.querySelectorAll("button").forEach(b => { b.disabled = true; });
    try { return await helper(path, data); }
    catch (e) { error = e.message === "not found" ? "Restart the app once to finish the update." : e.message || "The app's helper didn't answer."; }
    finally { show(); }
  }
  async function set(path, data) {
    const next = await run(path, data);
    if (next) { info = next; show(); }
  }

  async function startLink() {
    qr ||= new Promise((ok, no) => {
      const s = document.createElement("script");
      s.src = "vendor/qrcode.js"; s.onload = ok; s.onerror = () => { qr = null; no(new Error("The square code couldn't be drawn.")); };
      document.head.appendChild(s);
    });
    await qr.catch(() => {});
    const made = await run("/phone/code", {});
    if (!made) return;
    link = { code: made.code, until: Date.now() + made.seconds * 1000, count: info.devices.length, svg: window.qrcode ? square(info.url + "#" + made.code) : "" };
    show();
    watch();
  }
  // The new phone appears by itself.
  function watch() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!box.open || !link) return;
      const next = await helper("/phone").catch(() => null);
      if (!link) return;
      if (next) info = next;
      if (info.devices.length > link.count) { link = null; window.SLMultitasker?.toast?.("Your phone is linked"); show(); }
      else if (Date.now() > link.until) { link = null; show(); }
      else watch();
    }, 2500);
  }

  body.onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.forget) { link = null; return set("/phone/forget", { id: b.dataset.forget }); }
    if (b.dataset.do === "check") return set("/phone");
    if (b.dataset.do === "link") return startLink();
    link = null;
    set("/phone", { on: b.dataset.do === "on" });
  };
  function open() {
    $("qol-prefs-box").close();
    info = link = null; error = "";
    show();
    if (!box.open) box.showModal();
    set("/phone");
  }
  $("phone-open").onclick = open;
  $("phone-close").onclick = () => box.close();
  box.onclose = () => { link = null; clearTimeout(timer); };
  window.SLMultitaskerPhone = { open };
})();
