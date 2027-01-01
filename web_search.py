"""Web search for the Chat tab. Searching and reading pages is done by ddgs (MIT), installed once into its own folder."""
import importlib, ipaddress, os, shutil, socket, subprocess, sys, threading, time
from urllib.parse import urljoin, urlsplit

PACKAGES = ["ddgs==9.16.3", "primp==2.1.0", "lxml==6.2.1", "click==8.5.1"]
MAX_PAGE = 5 << 20
folder = ""
_lock = threading.Lock()


def configure(base):
    global folder
    # lxml fits one Python version, so another Python gets its own copy. The number at the end goes up with PACKAGES.
    folder = os.path.join(base, "web-search", f"py{sys.version_info[0]}{sys.version_info[1]}-1")


def ready():
    return os.path.isdir(folder)


def install():
    with _lock:
        if not ready():
            pip_install(folder, PACKAGES, "Web search")
        return {"ready": True}


def pip_install(target, packages, what):
    """Installs packages into a folder of their own, which only appears when all of them are in it."""
    if sys.version_info < (3, 10):
        raise ValueError(f"{what} needs Python 3.10 or newer. Install it from python.org, then restart the app.")
    tmp = target + ".part"
    shutil.rmtree(tmp, ignore_errors=True)
    try:
        p = subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary", ":all:", "--target", tmp, *packages],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", timeout=600,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        raise ValueError("The download took too long. Check your connection and try again.") from None
    if p.returncode:
        raise ValueError(f"{what} couldn't be installed: " + ((p.stdout or "").strip().splitlines() or ["pip failed"])[-1][:300])
    os.replace(tmp, target)


def _module(name):
    if not ready():
        raise ValueError("Web search isn't installed yet. Click Web under the message box.")
    if folder not in sys.path:
        sys.path.append(folder)
        importlib.invalidate_caches()
    return importlib.import_module(name)


def search(query):
    query = " ".join(str(query or "").split())[:300]
    if not query:
        raise ValueError("The search is empty.")
    ddgs = _module("ddgs")
    found = []
    for attempt in range(3):  # an engine that blocks a search often answers the next one
        if attempt:
            time.sleep(1)
        try:
            found = ddgs.DDGS(timeout=10).text(query, max_results=6)
            break
        except Exception:  # ddgs also raises when no engine found anything
            pass
    if not found:
        raise ValueError("The search engines returned nothing. They sometimes block automatic searches for a while. Try again later or use other words.")
    return {"results": [{"title": str(r.get("title") or "")[:200], "url": str(r.get("href") or ""), "text": str(r.get("body") or "")[:500]}
                        for r in found if str(r.get("href") or "").startswith(("http://", "https://"))]}


def _article(html):
    """The text of a page without its menus, which would fill the context of a small model."""
    root = _module("lxml.html").fromstring(html)
    parts = root.xpath("//article | //main | //*[@role='main']")
    main = max(parts, key=lambda e: len(e.text_content()), default=None)
    if main is None or len(main.text_content().strip()) < 200:
        main = root
    for e in main.xpath(".//script | .//style | .//noscript | .//template | .//svg | .//nav | .//aside | .//footer | .//form | .//button | .//*[@role='navigation']"):
        if e.getparent() is not None:
            e.drop_tree()
    for e in main.xpath(".//ul | .//ol"):  # a menu: many links with short names and hardly any other text
        links = [len(a.text_content().strip()) for a in e.iter("a")]
        if len(links) > 5 and sum(links) > 0.8 * len("".join(e.text_content().split())) and sum(links) < 25 * len(links) and e.getparent() is not None:
            e.drop_tree()
    for e in main.iter("p", "div", "section", "li", "tr", "br", "pre", "blockquote", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6"):
        e.text, e.tail = "\n" + (e.text or ""), "\n" + (e.tail or "")
    for e in main.iter("td", "th"):
        e.tail = " | " + (e.tail or "")
    lines = (" ".join(line.split()) for line in main.text_content().split("\n"))
    return "\n".join(line for line in lines if line.strip(" |"))


def _public(host):
    """False for this PC, its network, and any name that Windows can't look up."""
    try:
        return all(ipaddress.ip_address(a[4][0].split("%")[0]).is_global for a in socket.getaddrinfo(host or "localhost", None))
    except (OSError, ValueError):
        return False


def read(url):
    """A page as text. Every redirect is checked too, so that no page can lead to this PC or its network."""
    primp = _module("primp")
    client = primp.Client(impersonate="random", impersonate_os="random", follow_redirects=False, timeout=20)
    url = str(url or "")
    try:
        for _ in range(6):
            u = urlsplit(url)
            if u.scheme not in ("http", "https") or u.username or not _public(u.hostname):
                raise ValueError("That address can't be opened.")
            with client.get(url, stream=True) as r:
                headers = {k.lower(): v for k, v in r.headers.items()}
                if r.status_code in (301, 302, 303, 307, 308) and headers.get("location"):
                    url = urljoin(url, headers["location"])
                    continue
                if r.status_code != 200:
                    raise ValueError(f"The site answered with error {r.status_code}.")
                kind = headers.get("content-type", "text/html").split(";")[0].strip().lower()
                if not (kind.startswith("text/") or kind.endswith(("json", "xml"))):
                    raise ValueError(f"That isn't a text page ({kind}).")
                try:
                    content_len = int(str(headers.get("content-length") or "0").split(",", 1)[0].strip() or 0)
                except ValueError:
                    content_len = 0
                if content_len > MAX_PAGE:
                    raise ValueError("That page is too large.")
                text = r.text  # can be read only once
                return {"url": url, "text": (_article(text) if "html" in kind and text.strip() else text)[:60000]}
    except primp.PrimpError as e:
        raise ValueError("The page couldn't be opened.") from e
    raise ValueError("The page redirects too often.")
