"""Reading documents for Libraries. Run: python tests/test_documents.py
It installs the file reader into a temporary folder first. Set SL_ENGINE to a folder with llama-server to also try the search model."""
import io, os, sys, tempfile, types, unittest, zipfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import documents as d, web_search

ENGINE = os.environ.get("SL_ENGINE", "")


def pdf(*pages):
    objs = ["<</Type/Catalog/Pages 2 0 R>>", f"<</Type/Pages/Count {len(pages)}/Kids[{' '.join(f'{4 + 2 * i} 0 R' for i in range(len(pages)))}]>>", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    for i, text in enumerate(pages):
        draw = f"BT /F1 12 Tf 72 700 Td ({text}) Tj ET"
        objs += [f"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents {5 + 2 * i} 0 R>>", f"<</Length {len(draw)}>>stream\n{draw}\nendstream"]
    out, at = "%PDF-1.4\n", []
    for i, o in enumerate(objs):
        at.append(len(out))
        out += f"{i + 1} 0 obj{o}endobj\n"
    return (out + f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n" + "".join(f"{a:010} 00000 n \n" for a in at) + f"trailer<</Size {len(objs) + 1}/Root 1 0 R>>\nstartxref\n{len(out)}\n%%EOF").encode()


def docx(text):
    f = io.BytesIO()
    with zipfile.ZipFile(f, "w") as z:
        z.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/document.xml", f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>')
    return f.getvalue()


class Documents(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)  # Windows keeps loaded libraries locked
        d.configure(types.SimpleNamespace(A=types.SimpleNamespace(base=ENGINE or cls.tmp.name), NOWIN=0))
        d.reader = os.path.join(cls.tmp.name, "reader")
        web_search.pip_install(d.reader, d.PACKAGES, "The file reader")
        if not ENGINE:
            d.model = os.path.join(cls.tmp.name, "model.gguf")
            open(d.model, "wb").close()

    @classmethod
    def tearDownClass(cls):
        d.stop()
        cls.tmp.cleanup()

    def test_pdf_keeps_its_pages(self):
        self.assertEqual([p.strip() for p in d.read("a.pdf", pdf("First page", "Second page"))["text"].split("\f")], ["First page", "Second page"])

    def test_word(self):
        self.assertEqual(d.read("Caffè.docx", docx("Il caffè è pronto"))["text"].strip(), "Il caffè è pronto")

    def test_what_cannot_be_read(self):
        with self.assertRaisesRegex(ValueError, "scan"):
            d.read("scan.pdf", pdf(""))
        with self.assertRaisesRegex(ValueError, "damaged"):
            d.read("x.docx", b"not a document")

    def test_embed_checks_its_input(self):
        for bad in (None, [], ["  "], [5], ["a"] * 65):
            with self.assertRaises(ValueError):
                d.embed(bad)

    @unittest.skipUnless(ENGINE, "needs SL_ENGINE")
    def test_meaning(self):
        q, a, b = d.embed(["posso avere un cane?", "Pets are allowed, except snakes.", "The bus leaves at nine."])["vectors"]
        dot = lambda x, y: sum(i * j for i, j in zip(x, y))
        self.assertGreater(dot(q, a), dot(q, b) + 0.1)
        d.stop()
        self.assertIsNone(d._engine["proc"])


if __name__ == "__main__":
    unittest.main()
