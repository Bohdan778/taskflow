"""Files attached to tasks (#258): what is accepted, who can reach them,
and how they are sent back."""

import io
import struct
import time
import warnings
import zipfile
import zlib

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.tasks import files
from app.modules.tasks import service as task_service
from app.modules.tasks.service import ATTACHMENTS_LOCK
from tests.locks import run_after_commit_of

PDF = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


def rtf(body: bytes) -> bytes:
    return b"{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 " + body + b"\\par}"


# An OLE object as Word writes it (#333): the class, then its data in hex.
OLE_OBJECT = rb"{\object\objemb{\*\objclass Equation.3}{\*\objdata 0105000002000000}}"


def ooxml(
    folder: str,
    *,
    macros: bool = False,
    content_types: str = "<Types/>",
    parts: dict[str, bytes] | None = None,
    document: str = "<doc/>",
) -> bytes:
    """An OOXML zip; parts adds more entries by name, such as an embedding."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr(f"{folder}document.xml", document)
        if macros:
            archive.writestr(f"{folder}vbaProject.bin", b"\x00" * 10)
        for name, data in (parts or {}).items():
            archive.writestr(name, data)
    return buffer.getvalue()


def opendocument(
    mimetype: str,
    *extra: str,
    parts: dict[str, bytes] | None = None,
    content: str = "<office/>",
) -> bytes:
    """An OpenDocument zip; extra names more entries, such as a macro module,
    and parts adds entries with their own bytes."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("mimetype", mimetype, compress_type=zipfile.ZIP_STORED)
        archive.writestr("content.xml", content)
        for name in extra:
            archive.writestr(name, "<macro/>")
        for name, data in (parts or {}).items():
            archive.writestr(name, data)
    return buffer.getvalue()


# An OLE compound file, as an embedded object or ActiveX control is stored.
OLE_STORAGE = files.OLE2 + b"\x00" * 504


def corrupt(data: bytes, name: str) -> bytes:
    """The zip with the deflate stream of entry name broken."""
    at = data.index(name.encode()) + len(name)
    return data[:at] + b"\xff\xff\xff\xff" + data[at + 4 :]


def twice(name: str, first: str, second: str) -> bytes:
    """An OOXML zip with two entries called name (zipfile warns, Office may
    read either)."""
    buffer = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr(name, first)
            archive.writestr("word/document.xml", "<doc/>")
            archive.writestr(name, second)
    return buffer.getvalue()


def unlisted(data: bytes, name: str) -> bytes:
    """The zip with entry name dropped from its central directory, so that
    only its local header is left (#335): a reader of the directory does
    not see it, a repair that walks the local headers does."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        start = archive.start_dir
    end = data.rindex(b"PK\x05\x06")
    directory, kept, at = data[start:end], b"", 0
    count = 0
    while at < len(directory):
        name_length, extra_length, comment_length = struct.unpack_from("<3H", directory, at + 28)
        record = directory[at : at + 46 + name_length + extra_length + comment_length]
        if record[46 : 46 + name_length] != name.encode():
            kept += record
            count += 1
        at += len(record)
    record_end = bytearray(data[end : end + 22])
    struct.pack_into("<2H2L", record_end, 8, count, count, len(kept), start)
    return data[:start] + kept + bytes(record_end)


def renamed(data: bytes, name: str, listed_as: str) -> bytes:
    """The zip with entry name listed in its central directory as listed_as,
    a name of the same length; its local header keeps the real one (#335)."""
    assert len(listed_as) == len(name)
    at = data.rindex(name.encode())  # the directory comes after the entries
    return data[:at] + listed_as.encode() + data[at + len(name) :]


def padded(data: bytes) -> bytes:
    """The zip with bytes that no entry owns before its central directory."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        start = archive.start_dir
    gap = b"\x00" * 64
    end = data.rindex(b"PK\x05\x06")
    record_end = bytearray(data[end : end + 22])
    struct.pack_into("<L", record_end, 16, start + len(gap))
    return data[:start] + gap + data[start:end] + bytes(record_end)


def unicode_path(mimetype: str, name: str, shown_as: str) -> bytes:
    """An OpenDocument zip with an entry called name that carries a Unicode
    Path extra field saying shown_as: Python 3.12 and later list the entry
    as shown_as, a reader of the raw name sees name (#372 review)."""
    body = struct.pack("<BL", 1, zlib.crc32(name.encode())) + shown_as.encode()
    entry = zipfile.ZipInfo(name)
    entry.extra = struct.pack("<HH", 0x7075, len(body)) + body
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("mimetype", mimetype)
        archive.writestr("content.xml", "<office/>")
        archive.writestr(entry, "<macro/>")
    return buffer.getvalue()


def local_entry(
    name: str,
    payload: bytes,
    *,
    compressed: int | None = None,
    size: int | None = None,
    flags: int = 0,
) -> bytes:
    """A stored local header and its data, as they would sit inside another
    entry's bytes (#372 review); compressed and size default to the
    payload's length."""
    length = len(payload)
    header = struct.pack(
        "<4s5H3L2H",
        files.ZIP,
        20,
        flags,
        0,
        0,
        0,
        0,
        length if compressed is None else compressed,
        length if size is None else size,
        len(name),
        0,
    )
    return header + name.encode() + payload


def hidden_in(kind: str, *entries: bytes) -> bytes:
    """A docx or odt with these local entries inside a stored picture."""
    if kind == "odt":
        return opendocument(
            files.KINDS["odt"].content_type, parts={"Pictures/a.png": b"".join(entries)}
        )
    return ooxml("word/", parts={"word/media/a.png": b"".join(entries)})


class _Unseekable(io.RawIOBase):
    """A stream zipfile cannot seek back in, so it writes every entry with a
    data descriptor after its data, as LibreOffice and Word do."""

    def __init__(self) -> None:
        self.buffer = io.BytesIO()

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:
        return self.buffer.write(data)


def streamed(entries: dict[str, bytes], *, zip64: bool = False) -> bytes:
    """A deflated zip with data descriptors; with zip64, 64-bit sizes too,
    so each descriptor takes 24 bytes."""
    stream = _Unseekable()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            with archive.open(name, "w", force_zip64=zip64) as entry:
                entry.write(data)
    return stream.buffer.getvalue()


def deflated_ooxml(folder: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr(f"{folder}document.xml", "<doc/>" * 1000)
    return buffer.getvalue()


def rels(*relationships: tuple[str, str, str]) -> bytes:
    """A .rels part with (type, target, target mode) relationships."""
    items = "".join(
        f'<Relationship Id="r{i}" Type="http://schemas.openxmlformats.org/officeDocument/'
        f'2006/relationships/{kind}" Target="{target}"{mode}/>'
        for i, (kind, target, mode) in enumerate(relationships)
    )
    return (
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org'
        f'/package/2006/relationships">{items}</Relationships>'
    ).encode()


EXTERNAL = ' TargetMode="External"'
DOCUMENT_RELS = "word/_rels/document.xml.rels"


W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def word(body: str) -> str:
    """A Word document part with this body."""
    return f"<w:document {W}><w:body><w:p>{body}</w:p></w:body></w:document>"


def simple_field(instruction: str) -> str:
    return f'<w:fldSimple w:instr="{instruction}"><w:r><w:t>x</w:t></w:r></w:fldSimple>'


def complex_field(*pieces: str) -> str:
    """A field as Word writes most of them: its instruction in runs between
    fldChar begin and separate. A piece "<" opens a field inside it."""
    runs = ['<w:r><w:fldChar w:fldCharType="begin"/></w:r>']
    for piece in pieces:
        if piece == "<":
            runs.append('<w:r><w:fldChar w:fldCharType="begin"/></w:r>')
        else:
            runs.append(f'<w:r><w:instrText xml:space="preserve">{piece}</w:instrText></w:r>')
    runs.append('<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>x</w:t></w:r>')
    runs.append('<w:r><w:fldChar w:fldCharType="end"/></w:r>')
    return "".join(runs)


ODF_NAMESPACES = (
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
    'xmlns:xlink="http://www.w3.org/1999/xlink" '
    'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"'
)


def odf_content(body: str) -> str:
    return (
        f"<office:document-content {ODF_NAMESPACES}><office:body>{body}"
        "</office:body></office:document-content>"
    )


def odf_dde() -> str:
    """An OpenDocument content.xml with a DDE connection."""
    return odf_content(
        "<text:dde-connection-decls><text:dde-connection-decl "
        'office:dde-application="cmd" text:name="a"/></text:dde-connection-decls>'
    )


def spaces(count: int) -> str:
    """Spaces, tabs and line ends mixed so that deflate cannot shrink them
    much (#372 review)."""
    chars, state = [], 1
    for _ in range(count):
        state = (state * 1103515245 + 12345) % 2**31
        chars.append(" \t\r\n"[state >> 29])
    return "".join(chars)


def sheet(
    *formulas: str, namespace: str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
) -> dict[str, bytes]:
    """An Excel sheet part with these cell formulas."""
    cells = "".join(f"<c><f>{formula}</f></c>" for formula in formulas)
    return {
        "xl/worksheets/sheet1.xml": (
            f'<worksheet xmlns="{namespace}"><sheetData><row>{cells}</row></sheetData></worksheet>'
        ).encode()
    }


def ods_formula(formula: str) -> str:
    return odf_content(
        f'<table:table><table:table-row><table:table-cell table:formula="{formula}"/>'
        "</table:table-row></table:table>"
    )


def field(instruction: bytes) -> bytes:
    """An RTF field with this instruction and "x" as its shown result."""
    return rb"{\field{\*\fldinst " + instruction + rb"}{\fldrslt x}}"


async def _task(client, headers) -> int:
    r = await client.post("/api/v1/tasks", json={"title": "Report"}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _url(task_id: int) -> str:
    return f"/api/v1/tasks/{task_id}/attachments"


async def _upload(client, headers, task_id: int, filename: str, data: bytes):
    return await client.post(
        _url(task_id),
        params={"filename": filename},
        content=data,
        headers={**headers, "Content-Type": "application/octet-stream"},
    )


async def test_upload_list_download_and_delete(client, auth_headers):
    task_id = await _task(client, auth_headers)

    r = await _upload(client, auth_headers, task_id, "Звіт за грудень.pdf", PDF)
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["filename"] == "Звіт за грудень.pdf"
    assert created["content_type"] == "application/pdf"
    assert created["size"] == len(PDF)
    assert created["task_id"] == task_id

    r = await client.get(_url(task_id), headers=auth_headers)
    assert r.status_code == 200
    assert [a["id"] for a in r.json()] == [created["id"]]
    assert "content" not in r.json()[0]

    r = await client.get(f"{_url(task_id)}/{created['id']}/download", headers=auth_headers)
    assert r.status_code == 200
    assert r.content == PDF
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["content-disposition"].startswith("attachment;")
    assert "filename*=UTF-8''%D0%97%D0%B2%D1%96%D1%82" in r.headers["content-disposition"]
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in r.headers["content-security-policy"]

    r = await client.delete(f"{_url(task_id)}/{created['id']}", headers=auth_headers)
    assert r.status_code == 204
    r = await client.get(_url(task_id), headers=auth_headers)
    assert r.json() == []


@pytest.mark.parametrize(
    ("filename", "data", "content_type"),
    [
        ("plan.docx", ooxml("word/"), files.KINDS["docx"].content_type),
        ("budget.xlsx", ooxml("xl/"), files.KINDS["xlsx"].content_type),
        ("deck.pptx", ooxml("ppt/"), files.KINDS["pptx"].content_type),
        (
            "notes.odt",
            opendocument(files.KINDS["odt"].content_type),
            files.KINDS["odt"].content_type,
        ),
        # Only a Basic/ or Scripts/ folder means macros, not a file named so (#332).
        (
            "sheet.ods",
            opendocument(files.KINDS["ods"].content_type, "Pictures/basic.png"),
            files.KINDS["ods"].content_type,
        ),
        ("letter.rtf", rtf(b"Hello"), "application/rtf"),
        # Pictures and Word's data store are not embedded objects (#333).
        ("photo.rtf", rtf(rb"{\pict\pngblip 89504e47}"), "application/rtf"),
        ("word.rtf", rtf(rb"{\*\datastore 0105000002000000}"), "application/rtf"),
        # A shape with ordinary properties is not a linked picture.
        ("shape.rtf", rtf(rb"{\shp{\*\shpinst{\sp{\sn fillColor}{\sv 255}}}}"), "application/rtf"),
        ("lines.rtf", rtf(b"one\\par\r\ntwo\\\r\nthree"), "application/rtf"),
        # Ordinary fields: a page number and a link the reader can click.
        ("page.rtf", rtf(field(b"PAGE")), "application/rtf"),
        ("hyperlink.rtf", rtf(field(b'HYPERLINK "https://example.com"')), "application/rtf"),
        # As Word writes them: split into runs, with a switch, a form field's
        # data, a formula, and a link whose address has "link" in it.
        (
            "word.fields.rtf",
            rtf(
                field(rb"{\rtlch\insrsid1  PAGE }{\insrsid1 \\* MERGEFORMAT }")
                + field(rb"{ FORMTEXT }{{\*\datafield 8001000000}}")
                + field(rb" = Linkage * 2 ")
                + field(rb"SEQ \uc1 Figure\u8211 ?\u8212 \'3f\\* ARABIC")
                + field(rb' HYPERLINK "https://example.com/link/dde" \\o "Print this" ')
            ),
            "application/rtf",
        ),
        # Links the reader opens by clicking, and images in the file itself.
        (
            "links.docx",
            ooxml(
                "word/",
                parts={
                    DOCUMENT_RELS: rels(
                        ("hyperlink", "https://example.com", EXTERNAL),
                        ("image", "media/image1.png", ""),
                    )
                },
            ),
            files.KINDS["docx"].content_type,
        ),
        # Ordinary Word fields, and ODF and Excel files without links.
        (
            "fields.docx",
            ooxml(
                "word/",
                document=word(
                    simple_field(" PAGE ")
                    + complex_field(' HYPERLINK "https://example.com/dde" ', r"\h")
                ),
            ),
            files.KINDS["docx"].content_type,
        ),
        # Citations and mail merge as Word writes them: a refused word in a
        # title or a field name, and a field inside an IF or a formula.
        (
            "citations.docx",
            ooxml(
                "word/",
                document=word(
                    complex_field(
                        ' ADDIN ZOTERO_ITEM CSL_CITATION {"title":"A Link Prediction Survey"} '
                    )
                    + simple_field(" MERGEFIELD Database ")
                    + complex_field(" IF ", "<", " MERGEFIELD x ", " = 1 a b")
                    + complex_field(" = ", "<", " NUMPAGES ", " - 1 ")
                ),
            ),
            files.KINDS["docx"].content_type,
        ),
        # Ordinary formulas: a table column, a quoted sheet, a "|" in a string.
        (
            "formulas.xlsx",
            ooxml(
                "xl/",
                parts=sheet(
                    "SUM(Table1[Col])+Sheet2!A1",
                    "'My Sheet'!A1",
                    'IF(A1="a|b",1,2)',
                    'HYPERLINK("https://example.com","x")',
                ),
            ),
            files.KINDS["xlsx"].content_type,
        ),
        (
            "formulas.ods",
            opendocument(
                files.KINDS["ods"].content_type, content=ods_formula("of:=SUM([.A1:.A2])")
            ),
            files.KINDS["ods"].content_type,
        ),
        (
            "picture.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content(
                    '<draw:image xlink:href="Pictures/a.png"/>'
                    '<draw:object xlink:href="./Object 1"/>'
                ),
            ),
            files.KINDS["odt"].content_type,
        ),
        # A mail merge query with no data source has nothing to run against.
        (
            "query.docx",
            ooxml(
                "word/",
                parts={
                    "word/settings.xml": (
                        f'<w:settings {W}><w:mailMerge><w:query w:val="SELECT * FROM t"/>'
                        "</w:mailMerge></w:settings>"
                    ).encode()
                },
            ),
            files.KINDS["docx"].content_type,
        ),
        (
            "text.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content("<office:text><text:p>Hello</text:p></office:text>"),
            ),
            files.KINDS["odt"].content_type,
        ),
        # A chart keeps its data as an xlsx package, not an OLE object.
        (
            "chart.docx",
            ooxml("word/", parts={"word/embeddings/Microsoft_Excel_Worksheet.xlsx": ooxml("xl/")}),
            files.KINDS["docx"].content_type,
        ),
        (
            "chart.ods",
            opendocument(files.KINDS["ods"].content_type, "Object 1/content.xml"),
            files.KINDS["ods"].content_type,
        ),
        # Entries followed by data descriptors, as LibreOffice and Word
        # write them, pass the local header check (#335).
        (
            "streamed.docx",
            streamed({"[Content_Types].xml": b"<Types/>", "word/document.xml": b"<doc/>"}),
            files.KINDS["docx"].content_type,
        ),
        (
            "zip64.docx",
            streamed(
                {"[Content_Types].xml": b"<Types/>", "word/document.xml": b"<doc/>"}, zip64=True
            ),
            files.KINDS["docx"].content_type,
        ),
        (
            "streamed.odt",
            streamed(
                {
                    "mimetype": files.KINDS["odt"].content_type.encode(),
                    "content.xml": b"<office/>",
                }
            ),
            files.KINDS["odt"].content_type,
        ),
        # A workbook stored in a docx: its parts are read as hidden ones
        # (#372 review) and, being ordinary, pass.
        (
            "stored_chart.docx",
            ooxml(
                "word/",
                parts={
                    "word/embeddings/Microsoft_Excel_Worksheet.xlsx": ooxml(
                        "xl/",
                        parts={
                            **sheet("SUM(A1:A3)"),
                            "xl/_rels/workbook.xml.rels": rels(
                                ("hyperlink", "https://example.com", EXTERNAL)
                            ),
                        },
                    )
                },
            ),
            files.KINDS["docx"].content_type,
        ),
        # A hidden part with bytes after its root element: read up to there.
        (
            "nested_junk.docx",
            hidden_in("docx", local_entry("word/document.xml", word("").encode() + b"\x01junk")),
            files.KINDS["docx"].content_type,
        ),
        ("table.CSV", b"a,b\n1,2\n", "text/csv; charset=utf-8"),
        ("todo.txt", "Купити молоко\n".encode(), "text/plain; charset=utf-8"),
        ("scan.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 20, "image/png"),
    ],
)
async def test_accepted_types(client, auth_headers, filename, data, content_type):
    task_id = await _task(client, auth_headers)
    r = await _upload(client, auth_headers, task_id, filename, data)
    assert r.status_code == 201, r.text
    assert r.json()["content_type"] == content_type


@pytest.mark.parametrize(
    ("filename", "data", "message"),
    [
        ("page.html", b"<html><script>alert(1)</script></html>", "cannot be attached"),
        ("logo.svg", b"<svg onload=alert(1)/>", "cannot be attached"),
        ("setup.exe", b"MZ\x90\x00", "cannot be attached"),
        ("macro.docm", ooxml("word/", macros=True), "cannot be attached"),
        ("macro.docx", ooxml("word/", macros=True), "macros"),
        # LibreOffice Basic and script macros in OpenDocument files (#332),
        # in the document itself or in an object embedded in it.
        (
            "basic.odt",
            opendocument(files.KINDS["odt"].content_type, "Basic/Standard/Module1.xml"),
            "macros",
        ),
        (
            "python.ods",
            opendocument(files.KINDS["ods"].content_type, "Scripts/python/run.py"),
            "macros",
        ),
        (
            "embedded.odp",
            opendocument(files.KINDS["odp"].content_type, "Object 1/Basic/Standard/Module1.xml"),
            "macros",
        ),
        # The folder entry alone is enough; case and Windows separators do not matter.
        ("folder.odt", opendocument(files.KINDS["odt"].content_type, "Basic/"), "macros"),
        (
            "upper.odt",
            opendocument(files.KINDS["odt"].content_type, "BASIC/Standard/Module1.xml"),
            "macros",
        ),
        (
            "backslash.odt",
            opendocument(files.KINDS["odt"].content_type, "Basic\\Standard\\Module1.xml"),
            "macros",
        ),
        # RTF with an embedded or linked OLE object (#333): in a group, alone,
        # after an escaped backslash, in capitals, or with a number after it.
        ("ole.rtf", rtf(OLE_OBJECT), "remove the object, or save the file as .pdf"),
        ("data.rtf", rtf(rb"{\*\objdata 0105000002000000}"), "embedded objects"),
        ("link.rtf", rtf(rb"{\object\objautlink\objupdate}"), "embedded objects"),
        ("after.rtf", rtf(rb"\\\object"), "embedded objects"),
        ("upper.rtf", rtf(rb"{\OBJECT\OBJDATA 01}"), "embedded objects"),
        ("sized.rtf", rtf(rb"{\object\objw300\objh200}"), "embedded objects"),
        ("bare.rtf", b"{\\rtf1" + OLE_OBJECT + b"}", "embedded objects"),
        # Any "\obj" is refused, even after an escaped backslash: raw \bin data
        # can end in a backslash that would pair with the next control word.
        ("bin.rtf", rtf(rb"{\bin1 \\object\bin1 \\objdata 0105}"), "embedded objects"),
        ("escaped.rtf", rtf(rb"see \\object and \\objdata"), "embedded objects"),
        # Line breaks and NUL bytes inside the word are looked through.
        ("split.rtf", rtf(b"{\\o\r\nbject\\ob\x00jdata 01}"), "embedded objects"),
        # RTF fields that run a program or fetch another file, however the
        # instruction is spelled, and a template fetched from elsewhere.
        ("dde.rtf", rtf(field(rb"DDEAUTO c:\\windows\\system32\\cmd.exe")), "links"),
        ("split.dde.rtf", rtf(field(rb"{D}{\i DE} cmd")), "links"),
        ("hex.dde.rtf", rtf(field(rb"\'44\'44E cmd")), "links"),
        ("unicode.dde.rtf", rtf(field(rb"D\uc1\u68 xE cmd")), "links"),
        # Where \uc is not 1, or the fallback is not one plain character,
        # Word may skip other characters than the check: \u is refused there.
        ("uc7.rtf", b"{\\rtf1\\uc7 " + field(rb"\u32 PPAGE xDDEAUTO cmd") + b"}", "links"),
        ("uc0.rtf", b"{\\rtf1\\uc0 " + field(rb"\u68 DEAUTO cmd") + b"}", "links"),
        ("uc.inside.rtf", rtf(field(rb"{\uc5 }\u68 ?DEAUTO cmd")), "links"),
        ("no.fallback.rtf", rtf(field(rb"PAGE\u32 {}x")), "links"),
        ("lower.rtf", rtf(field(rb" includepicture \"http://example.com/a.png\"")), "links"),
        ("text.rtf", rtf(field(rb'INCLUDETEXT "\\\\host\\share\\a.doc"')), "links"),
        ("import.rtf", rtf(field(rb"IMPORT http://example.com/a.wmf")), "links"),
        ("ole.link.rtf", rtf(field(rb"LINK Excel.Sheet.8 book.xls")), "links"),
        # A field inside an instruction computes it, so it cannot be read.
        ("nested.rtf", rtf(field(rb"{\field{\*\fldinst QUOTE 68 68 69}}")), "links"),
        ("bin.field.rtf", rtf(field(rb"\bin3 DDE")), "links"),
        # Text that Word leaves out does not hide the field type (#338 review).
        ("ignorable.rtf", rtf(field(rb"{\*\foo ABC}DDEAUTO cmd")), "links"),
        ("picture.rtf", rtf(field(rb"{\pict\wmetafile8 AB}DDEAUTO cmd")), "links"),
        ("bookmark.rtf", rtf(field(rb"{\bkmkstart X}DDEAUTO cmd")), "links"),
        ("after.page.rtf", rtf(field(rb"PAGE {\*\x x}DDEAUTO cmd")), "links"),
        # Fields not on the allowlist, and two instructions in one field.
        ("database.rtf", rtf(field(rb"DATABASE \d c:\\data.mdb")), "links"),
        ("macro.rtf", rtf(field(rb"MACROBUTTON Run Click")), "links"),
        ("unknown.rtf", rtf(field(rb"NOSUCHFIELD x")), "links"),
        ("two.rtf", rtf(rb"{\field{\*\fldinst D}{\*\fldinst DEAUTO cmd}{\fldrslt x}}"), "links"),
        ("template.rtf", rtf(rb"{\*\template http://example.com/t.dot}"), "links"),
        # Other ways RTF has Word open a file elsewhere (#338 review).
        (
            "mailmerge.rtf",
            rtf(rb"{\*\mailmerge\mmmaintypeform{\*\mmdatasource \\\\host\\s\\a.mdb}}"),
            "links",
        ),
        ("subdocument.rtf", rtf(rb"{\*\filetbl{\file\fid1 sub.doc;}}\subdocument1"), "links"),
        (
            "linked.picture.rtf",
            rtf(rb"{\shp{\*\shpinst{\sp{\sn pib\'4eame}{\sv \\\\host\\s\\a.png}}}}"),
            "links",
        ),
        ("long.rtf", rtf(field(b"PAGE " + b"x" * files.FIELD_INSTRUCTION_MAX)), "links"),
        # OLE objects and ActiveX controls inside Office and OpenDocument
        # files, under any name, and embedded files with macros.
        (
            "ole.docx",
            ooxml("word/", parts={"word/embeddings/oleObject1.bin": OLE_STORAGE}),
            "embedded objects",
        ),
        (
            "renamed.xlsx",
            ooxml("xl/", parts={"xl/media/image1.png": OLE_STORAGE}),
            "embedded objects",
        ),
        (
            "activex.pptx",
            ooxml("ppt/", parts={"ppt/activeX/activeX1.bin": OLE_STORAGE}),
            "embedded objects",
        ),
        (
            "macro.inside.docx",
            ooxml(
                "word/",
                content_types='<Default Extension="xlsm" '
                'ContentType="application/vnd.ms-excel.sheet.macroEnabled.12"/>',
            ),
            "macros",
        ),
        # An ActiveX control kept as XML only, and parts that Office fetches
        # from another computer or imports from another format (#338 review).
        (
            "activex.xml.docx",
            ooxml(
                "word/",
                content_types='<Default Extension="xml" '
                'ContentType="application/vnd.ms-office.activeX+xml"/>',
                parts={"word/activeX/activeX1.xml": b"<ax/>"},
            ),
            "embedded objects",
        ),
        (
            "linked.ole.docx",
            ooxml("word/", parts={DOCUMENT_RELS: rels(("oleObject", "http://x/a.rtf", EXTERNAL))}),
            "links",
        ),
        (
            "template.docx",
            ooxml(
                "word/",
                parts={
                    "word/_rels/settings.xml.rels": rels(
                        ("attachedTemplate", "http://x/t.dotm", EXTERNAL)
                    )
                },
            ),
            "links",
        ),
        (
            "encoded.docx",
            ooxml(
                "word/",
                parts={
                    DOCUMENT_RELS: rels(
                        ("oleObject", "http://x/a.rtf", ' TargetMode="&#69;xternal"')
                    )
                },
            ),
            "links",
        ),
        (
            "altchunk.docx",
            ooxml("word/", parts={DOCUMENT_RELS: rels(("aFChunk", "afchunk.rtf", ""))}),
            "embedded objects",
        ),
        (
            "doctype.docx",
            ooxml(
                "word/", parts={DOCUMENT_RELS: b'<!DOCTYPE r [<!ENTITY a "b">]><Relationships/>'}
            ),
            "not a valid .docx",
        ),
        # DDE and fields that fetch files in Word, however the instruction is
        # split into runs, in the body or a header; a field inside another.
        (
            "dde.docx",
            ooxml("word/", document=word(simple_field(" DDEAUTO c:\\windows\\cmd.exe "))),
            "links",
        ),
        (
            "split.dde.docx",
            ooxml("word/", document=word(complex_field(" DD", "EAUTO cmd /c calc "))),
            "links",
        ),
        (
            "header.dde.docx",
            ooxml("word/", parts={"word/header1.xml": word(complex_field("DDE cmd")).encode()}),
            "links",
        ),
        (
            "include.docx",
            ooxml(
                "word/", document=word(simple_field("INCLUDEPICTURE &quot;http://x/a.png&quot;"))
            ),
            "links",
        ),
        (
            "quoted.docx",
            ooxml("word/", document=word(simple_field("&quot;DDEAUTO&quot; c:\\x"))),
            "links",
        ),
        (
            "nested.docx",
            ooxml("word/", document=word(complex_field("<", "QUOTE 68 68 69", " cmd"))),
            "links",
        ),
        # Other namespaces and places Office reads the same way (#339 review):
        # strict OOXML, a main part outside word/ or not named .xml, UTF-16,
        # and ODF namespaces of another version.
        (
            "strict.docx",
            ooxml(
                "word/",
                document=word(simple_field("DDEAUTO cmd")).replace(
                    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
                    "http://purl.oclc.org/ooxml/wordprocessingml/main",
                ),
            ),
            "links",
        ),
        (
            "elsewhere.docx",
            ooxml("word/", parts={"main/doc.bin": word(simple_field("DDEAUTO cmd")).encode()}),
            "links",
        ),
        (
            "utf16.docx",
            ooxml(
                "word/",
                parts={"word/header1.xml": word(simple_field("DDEAUTO cmd")).encode("utf-16")},
            ),
            "links",
        ),
        (
            "version.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content(
                    "<t:dde-connection-decl "
                    'xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.2"/>'
                ),
            ),
            "links",
        ),
        # A field left open, and an instruction too long to read (#339 review).
        (
            "open.docx",
            ooxml(
                "word/",
                document=word(
                    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                    "<w:r><w:instrText>DDEAUTO cmd</w:instrText></w:r>"
                ),
            ),
            "links",
        ),
        (
            "long.docx",
            ooxml(
                "word/", document=word(complex_field("PAGE " + "ab " * files.FIELD_INSTRUCTION_MAX))
            ),
            "links",
        ),
        # DDE links and sections or tables fetched from another file in ODF.
        (
            "dde.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content(
                    "<text:dde-connection-decls><text:dde-connection-decl "
                    'office:dde-application="cmd" text:name="a"/></text:dde-connection-decls>'
                ),
            ),
            "links",
        ),
        (
            "dde.ods",
            opendocument(
                files.KINDS["ods"].content_type,
                content=odf_content("<table:dde-links><table:dde-link/></table:dde-links>"),
            ),
            "links",
        ),
        (
            "section.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content('<text:section-source xlink:href="http://x/a.odt"/>'),
            ),
            "links",
        ),
        (
            "table.source.ods",
            opendocument(
                files.KINDS["ods"].content_type,
                parts={
                    "styles.xml": odf_content(
                        '<table:table-source xlink:href="file:///c:/a.ods"/>'
                    ).encode()
                },
            ),
            "links",
        ),
        # Links in formulas, with no external link part (#339 review).
        ("dde.formula.xlsx", ooxml("xl/", parts=sheet("cmd|' /C calc'!A0")), "links"),
        (
            "book.xlsx",
            ooxml("xl/", parts=sheet("'file:///c:/[other.xlsx]Sheet1'!A1")),
            "links",
        ),
        ("index.xlsx", ooxml("xl/", parts=sheet("[1]Sheet1!A1")), "links"),
        ("web.xlsx", ooxml("xl/", parts=sheet('_xlfn.WEBSERVICE("http://x")')), "links"),
        (
            "strict.xlsx",
            ooxml(
                "xl/",
                parts=sheet(
                    "cmd|'x'!A0", namespace="http://purl.oclc.org/ooxml/spreadsheetml/main"
                ),
            ),
            "links",
        ),
        (
            "dde.formula.ods",
            opendocument(
                files.KINDS["ods"].content_type,
                content=ods_formula("of:=DDE(&quot;soffice&quot;;&quot;a&quot;;&quot;b&quot;)"),
            ),
            "links",
        ),
        (
            "book.ods",
            opendocument(
                files.KINDS["ods"].content_type,
                content=ods_formula("of:=['file:///c:/a.ods'#$Sheet1.A1]"),
            ),
            "links",
        ),
        # A Word mail merge data source, and pictures or objects loaded from
        # another file in Word and ODF (#339 review).
        (
            "mailmerge.docx",
            ooxml(
                "word/",
                parts={
                    "word/settings.xml": (
                        f"<w:settings {W}><w:mailMerge>"
                        '<w:query w:val="SELECT * FROM t"/><w:connectString w:val="DSN=x"/>'
                        "</w:mailMerge></w:settings>"
                    ).encode()
                },
            ),
            "links",
        ),
        (
            "linked.image.docx",
            ooxml("word/", parts={DOCUMENT_RELS: rels(("image", "http://x/a.png", EXTERNAL))}),
            "links",
        ),
        (
            "linked.image.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content('<draw:image xlink:href="http://x/a.png"/>'),
            ),
            "links",
        ),
        (
            "frame.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                content=odf_content('<draw:floating-frame xlink:href="../outside.odt"/>'),
            ),
            "links",
        ),
        # Excel links to other workbooks or DDE servers, and data connections.
        (
            "external.xlsx",
            ooxml("xl/", parts={"xl/externalLinks/externalLink1.xml": b"<externalLink/>"}),
            "links",
        ),
        (
            "connections.xlsx",
            ooxml("xl/", parts={"xl/connections.xml": b"<connections/>"}),
            "links",
        ),
        (
            "ole.odt",
            opendocument(files.KINDS["odt"].content_type, parts={"Object 1": OLE_STORAGE}),
            "embedded objects",
        ),
        (
            "renamed.odp",
            opendocument(files.KINDS["odp"].content_type, parts={"Pictures/a.png": OLE_STORAGE}),
            "embedded objects",
        ),
        # Their macros cannot be checked, so the old binary formats are refused (#262).
        ("old.doc", files.OLE2 + b"\x00" * 100, "save the file as .docx"),
        ("OLD.XLS", files.OLE2 + b"\x00" * 100, "save the file as .xlsx"),
        ("old.ppt", files.OLE2 + b"\x00" * 100, "save the file as .pptx"),
        ("fake.pdf", b"MZ\x90\x00 not a pdf", "not a valid .pdf"),
        ("fake.docx", b"PK\x03\x04 broken zip", "not a valid .docx"),
        # Two entries of one name: the macro content type in the first one
        # must not hide behind a clean second one (#338 review).
        (
            "twice.docx",
            twice(
                "[Content_Types].xml",
                '<Default Extension="xlsm" '
                'ContentType="application/vnd.ms-excel.sheet.macroEnabled.12"/>',
                "<Types/>",
            ),
            "not a valid .docx",
        ),
        (
            "case.docx",
            ooxml("word/", parts={"WORD/DOCUMENT.XML": b"<other/>"}),
            "not a valid .docx",
        ),
        # A zip whose local headers do not match its central directory
        # (#335): the macros are in a local entry the directory leaves out,
        # or lists under another name, and a repair would find them.
        (
            "unlisted.docx",
            unlisted(ooxml("word/", macros=True), "word/vbaProject.bin"),
            "not a valid .docx",
        ),
        (
            "unlisted.odt",
            unlisted(
                opendocument(files.KINDS["odt"].content_type, "Basic/Standard/Module1.xml"),
                "Basic/Standard/Module1.xml",
            ),
            "not a valid .odt",
        ),
        (
            "renamed.docx",
            renamed(ooxml("word/", macros=True), "word/vbaProject.bin", "word/xbaProject.bin"),
            "not a valid .docx",
        ),
        (
            "renamed.odt",
            renamed(
                opendocument(files.KINDS["odt"].content_type, "Basic/Standard/Module1.xml"),
                "Basic/Standard/Module1.xml",
                "Xasic/Standard/Module1.xml",
            ),
            "not a valid .odt",
        ),
        ("padded.xlsx", padded(ooxml("xl/")), "not a valid .xlsx"),
        # A macro module listed under another name by a Unicode Path field,
        # which Python reads from 3.12 on and LibreOffice does not.
        (
            "unicode_path.odt",
            unicode_path(
                files.KINDS["odt"].content_type, "Basic/Standard/Module1.xml", "Pictures/m.xml"
            ),
            "not a valid .odt",
        ),
        # A local header inside another entry's stored bytes, which a repair
        # that scans for signatures would read as an entry (#335).
        (
            "nested.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                parts={
                    "Pictures/a.png": opendocument(
                        files.KINDS["odt"].content_type, "Basic/Standard/Module1.xml"
                    )
                },
            ),
            "macros",
        ),
        (
            "nested.docx",
            ooxml("word/", parts={"word/media/a.png": ooxml("word/", macros=True)}),
            "macros",
        ),
        (
            "nested_ole.docx",
            ooxml(
                "word/", parts={"word/media/a.png": ooxml("word/", parts={"x.bin": OLE_STORAGE})}
            ),
            "embedded objects",
        ),
        # Parts of a document hidden inside another entry, which the same
        # repair would read: DDE, fields, external links (#372 review).
        (
            "nested_dde.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                parts={
                    "Pictures/a.png": opendocument(
                        files.KINDS["odt"].content_type,
                        content=odf_content(
                            "<text:dde-connection-decls><text:dde-connection-decl "
                            'office:dde-application="cmd" text:name="a"/>'
                            "</text:dde-connection-decls>"
                        ),
                    )
                },
            ),
            "links",
        ),
        (
            "nested_field.docx",
            ooxml(
                "word/",
                parts={
                    "word/media/a.png": ooxml(
                        "word/", document=word(simple_field(" DDEAUTO c:\\windows\\cmd.exe "))
                    )
                },
            ),
            "links",
        ),
        (
            "nested_deflated_field.docx",
            ooxml(
                "word/",
                parts={
                    "word/media/a.png": streamed(
                        {"word/document.xml": word(simple_field(" DDEAUTO cmd ")).encode()}
                    )
                },
            ),
            "links",
        ),
        (
            "nested_rels.docx",
            ooxml(
                "word/",
                parts={
                    "word/media/a.png": ooxml(
                        "word/",
                        parts={DOCUMENT_RELS: rels(("oleObject", "http://x/a.rtf", EXTERNAL))},
                    )
                },
            ),
            "links",
        ),
        (
            "nested_content_types.docx",
            ooxml(
                "word/",
                parts={
                    "word/media/a.png": ooxml(
                        "word/",
                        content_types='<Default Extension="xlsm" '
                        'ContentType="application/vnd.ms-excel.sheet.macroEnabled.12"/>',
                    )
                },
            ),
            "macros",
        ),
        (
            "nested_external_link.xlsx",
            ooxml(
                "xl/",
                parts={
                    "xl/media/a.png": ooxml(
                        "xl/", parts={"xl/externalLinks/externalLink1.xml": b"<externalLink/>"}
                    )
                },
            ),
            "links",
        ),
        # A part whose XML starts after more spaces than the first bytes
        # read: on main since #339 for the file's own parts (#372 review).
        (
            "spaces.docx",
            ooxml("word/", document=" " * 70 + word(simple_field(" DDEAUTO cmd "))),
            "links",
        ),
        (
            "spaces.odt",
            opendocument(files.KINDS["odt"].content_type, content="\n" * 100 + odf_dde()),
            "links",
        ),
        (
            "nested_spaces.odt",
            opendocument(
                files.KINDS["odt"].content_type,
                parts={
                    "Pictures/a.png": opendocument(
                        files.KINDS["odt"].content_type, content=" " * 300 + odf_dde()
                    )
                },
            ),
            "links",
        ),
        (
            "nested_deflated_spaces.docx",
            ooxml(
                "word/",
                parts={
                    "word/media/a.png": streamed(
                        {
                            "word/document.xml": (
                                spaces(5000) + word(simple_field(" DDEAUTO c "))
                            ).encode()
                        }
                    )
                },
            ),
            "links",
        ),
        # A hidden part that breaks before its first element is refused: a
        # DOCTYPE (an entity could carry the DDE) or an encoding the parser
        # does not read (#372 review).
        (
            "nested_doctype.odt",
            hidden_in(
                "odt",
                local_entry(
                    "content.xml",
                    ('<!DOCTYPE d [<!ENTITY e "x">]>' + odf_dde()).encode(),
                ),
            ),
            "not a valid .odt",
        ),
        (
            "nested_utf32.odt",
            hidden_in("odt", local_entry("content.xml", odf_dde().encode("utf-32"))),
            "not a valid .odt",
        ),
        (
            "nested_shift_jis.odt",
            hidden_in(
                "odt",
                local_entry(
                    "content.xml",
                    ('<?xml version="1.0" encoding="shift_jis"?>' + odf_dde()).encode(),
                ),
            ),
            "not a valid .odt",
        ),
        (
            "nested_unknown_encoding.docx",
            hidden_in(
                "docx",
                local_entry(
                    "word/document.xml",
                    ('<?xml version="1.0" encoding="foo"?>' + word("")).encode(),
                ),
            ),
            "not a valid .docx",
        ),
        # A hidden stored part is read as far as either of its sizes says,
        # and without a size to where it breaks: a repair may read further
        # than the compressed size, and past bytes that look like a record.
        (
            "nested_short_size.odt",
            hidden_in("odt", local_entry("content.xml", odf_dde().encode(), compressed=60)),
            "links",
        ),
        (
            "nested_zero_size.odt",
            hidden_in("odt", local_entry("content.xml", odf_dde().encode(), compressed=0)),
            "links",
        ),
        (
            "nested_utf16_record.odt",
            hidden_in(
                "odt",
                local_entry(
                    "content.xml",
                    # "\u4b50\u0403" is b"PK\x03\x04" in UTF-16LE.
                    odf_dde()
                    .replace("<office:body>", "<office:body><text:p>\u4b50\u0403</text:p>")
                    .encode("utf-16-le"),
                    compressed=0,
                    size=0,
                    flags=0x08,
                ),
            ),
            "links",
        ),
        # A hidden .rels part is read up to where it breaks, as a reader
        # would read it.
        (
            "nested_rels_tail.docx",
            hidden_in(
                "docx",
                local_entry(
                    DOCUMENT_RELS,
                    rels(("oleObject", "http://x/a.rtf", EXTERNAL)).removesuffix(
                        b"</Relationships>"
                    ),
                ),
            ),
            "links",
        ),
        (
            "nested_rels_doctype.docx",
            hidden_in(
                "docx",
                local_entry(
                    DOCUMENT_RELS,
                    b"<!DOCTYPE r>" + rels(("oleObject", "http://x/a.rtf", EXTERNAL)),
                ),
            ),
            "not a valid .docx",
        ),
        # An encoding the parser does not read is a refused file, not a
        # server error (#372 review).
        (
            "encoding.docx",
            ooxml("word/", document='<?xml version="1.0" encoding="foo"?>' + word("")),
            "not a valid .docx",
        ),
        (
            "encoding_rels.docx",
            ooxml(
                "word/",
                parts={
                    DOCUMENT_RELS: b'<?xml version="1.0" encoding="shift_jis"?><Relationships/>'
                },
            ),
            "not a valid .docx",
        ),
        # The same OLE file compressed (#372 review).
        (
            "nested_deflated_ole.docx",
            ooxml("word/", parts={"word/media/a.png": streamed({"word/x.bin": OLE_STORAGE})}),
            "embedded objects",
        ),
        # A damaged entry is a refused file, not a server error (#338 review).
        (
            "damaged.docx",
            corrupt(deflated_ooxml("word/"), "word/document.xml"),
            "not a valid .docx",
        ),
        ("sheet.docx", ooxml("xl/"), "not a valid .docx"),
        ("binary.txt", b"abc\x00def", "not a valid .txt"),
        ("noext", PDF, "extension"),
        ("empty.pdf", b"", "empty"),
    ],
)
async def test_refused_files(client, auth_headers, filename, data, message):
    task_id = await _task(client, auth_headers)
    r = await _upload(client, auth_headers, task_id, filename, data)
    assert r.status_code == 422, r.text
    assert message in r.json()["error"]["message"]
    r = await client.get(_url(task_id), headers=auth_headers)
    assert r.json() == []


def test_the_rtf_field_scan_is_linear():
    # Escaped "\\fldinst" text once made each match read its whole group
    # again: this took over a minute (#338 review).
    group = b"{" + b"\\\\fldinst PAGE " * 4000 + b"}"
    started = time.monotonic()
    assert files.check_file("a.rtf", rtf(group * 3)) == "application/rtf"
    assert time.monotonic() - started < 5


async def test_a_zip_with_too_many_entries_is_refused(client, auth_headers, monkeypatch):
    # Each entry is opened to look for OLE objects, so their number is capped.
    monkeypatch.setattr(files, "ZIP_ENTRIES_MAX", 3)
    task_id = await _task(client, auth_headers)
    data = ooxml("word/", parts={"word/a.xml": b"<a/>", "word/b.xml": b"<b/>"})
    r = await _upload(client, auth_headers, task_id, "many.docx", data)
    assert r.status_code == 422, r.text
    assert "not a valid .docx" in r.json()["error"]["message"]


async def test_signatures_inside_entries_are_capped(client, auth_headers, monkeypatch):
    # Each local header signature inside an entry's bytes is read (#335),
    # so their number is capped as the entries' is: 10 MB of them took 16 s.
    monkeypatch.setattr(files, "ZIP_ENTRIES_MAX", 3)
    task_id = await _task(client, auth_headers)
    data = ooxml("word/", parts={"word/media/a.png": files.ZIP * 4})
    r = await _upload(client, auth_headers, task_id, "signatures.docx", data)
    assert r.status_code == 422, r.text
    assert "not a valid .docx" in r.json()["error"]["message"]
    data = ooxml("word/", parts={"word/media/a.png": files.ZIP * 3})
    r = await _upload(client, auth_headers, task_id, "signatures.docx", data)
    assert r.status_code == 201, r.text


async def test_names_of_headers_inside_entries_have_a_byte_budget(
    client, auth_headers, monkeypatch
):
    # Each such header can declare a 64 KB name, and 9,990 of them took up
    # to 27 s to read (#372 review), so all their names together are capped.
    monkeypatch.setattr(files, "HIDDEN_NAMES_MAX", 100)
    header = struct.pack("<4s5H3L2H", files.ZIP, 20, 0, 0, 0, 0, 0, 0, 0, 60, 0)
    task_id = await _task(client, auth_headers)
    data = ooxml("word/", parts={"word/media/a.png": (header + b"a" * 60) * 2})
    r = await _upload(client, auth_headers, task_id, "names.docx", data)
    assert r.status_code == 422, r.text
    assert "not a valid .docx" in r.json()["error"]["message"]
    data = ooxml("word/", parts={"word/media/a.png": header + b"a" * 60})
    r = await _upload(client, auth_headers, task_id, "names.docx", data)
    assert r.status_code == 201, r.text


async def test_compressed_bytes_inside_entries_have_a_budget(client, auth_headers, monkeypatch):
    # A hidden deflated entry is inflated until its first 8 bytes show, and
    # empty deflate blocks can put them far back (#372 review): the
    # compressed bytes read for all such entries together are capped.
    header = struct.pack("<4s5H3L2H", files.ZIP, 20, 0, 8, 0, 0, 0, 0, 0, 5, 0)
    empty_blocks = b"\x00\x00\x00\xff\xff" * 40  # stored, not final, no bytes
    final = b"\x01" + struct.pack("<HH", len(OLE_STORAGE), 0xFFFF ^ len(OLE_STORAGE))
    hidden = header + b"x.bin" + empty_blocks + final + OLE_STORAGE
    data = ooxml("word/", parts={"word/media/a.png": hidden})
    task_id = await _task(client, auth_headers)
    r = await _upload(client, auth_headers, task_id, "late.docx", data)
    assert r.status_code == 422, r.text
    assert "embedded objects" in r.json()["error"]["message"]
    monkeypatch.setattr(files, "HIDDEN_DEFLATED_MAX", 100)
    r = await _upload(client, auth_headers, task_id, "late.docx", data)
    assert r.status_code == 422, r.text
    assert "not a valid .docx" in r.json()["error"]["message"]


async def test_hidden_parts_are_read_within_a_budget(client, auth_headers, monkeypatch):
    # The parts hidden inside other entries are read up to HIDDEN_READ_MAX
    # bytes for the whole file (#372 review).
    nested = ooxml("word/", document=word("<w:r><w:t>" + "x" * 500 + "</w:t></w:r>"))
    data = ooxml("word/", parts={"word/media/a.png": nested})
    task_id = await _task(client, auth_headers)
    r = await _upload(client, auth_headers, task_id, "hidden.docx", data)
    assert r.status_code == 201, r.text
    monkeypatch.setattr(files, "HIDDEN_READ_MAX", 300)
    r = await _upload(client, auth_headers, task_id, "hidden.docx", data)
    assert r.status_code == 422, r.text
    assert "not a valid .docx" in r.json()["error"]["message"]


async def test_own_and_hidden_xml_share_one_budget(client, auth_headers, monkeypatch):
    # XML_MAX holds for the file's own parts and the hidden ones together,
    # so the hidden ones do not double the worst case (#372 review).
    own = word("<w:r><w:t>" + "x" * 300 + "</w:t></w:r>")
    hidden = ooxml("word/", document=word("<w:r><w:t>" + "y" * 300 + "</w:t></w:r>"))
    data = ooxml("word/", document=own, parts={"word/media/a.png": hidden})
    monkeypatch.setattr(files, "XML_MAX", len(own) + 100)  # each alone fits
    task_id = await _task(client, auth_headers)
    r = await _upload(client, auth_headers, task_id, "shared.docx", data)
    assert r.status_code == 422, r.text
    assert "too much text to check" in r.json()["error"]["message"]


async def test_relationship_parts_have_a_byte_budget(client, auth_headers, monkeypatch):
    # Every .rels part is parsed, so all of them together are capped.
    part = rels(("hyperlink", "https://example.com", EXTERNAL))
    monkeypatch.setattr(files, "RELS_MAX", len(part) + 10)
    task_id = await _task(client, auth_headers)
    data = ooxml("word/", parts={DOCUMENT_RELS: part, "word/_rels/b.xml.rels": part})
    r = await _upload(client, auth_headers, task_id, "rels.docx", data)
    assert r.status_code == 422, r.text
    assert "not a valid .docx" in r.json()["error"]["message"]


async def test_too_much_xml_to_read_is_said(client, auth_headers, monkeypatch):
    # The XML of an Office file is read up to XML_MAX bytes (#339 review).
    monkeypatch.setattr(files, "XML_MAX", 100)
    task_id = await _task(client, auth_headers)
    data = ooxml("word/", document=word(simple_field(" PAGE ") * 10))
    r = await _upload(client, auth_headers, task_id, "big.docx", data)
    assert r.status_code == 422, r.text
    assert "too much text to check" in r.json()["error"]["message"]


async def test_an_old_office_file_attached_earlier_still_downloads(client, auth_headers, db_engine):
    """Only new uploads of .doc/.xls/.ppt are refused (#262): one attached
    before keeps downloading, with the same safety headers."""
    from sqlalchemy import text

    task_id = await _task(client, auth_headers)
    data = files.OLE2 + b"\x00" * 100
    async with db_engine.begin() as conn:
        result = await conn.execute(
            text(
                "INSERT INTO task_attachments (task_id, filename, content_type, size, content) "
                "VALUES (:task_id, 'old.doc', 'application/msword', :size, :content) "
                "RETURNING id"
            ),
            {"task_id": task_id, "size": len(data), "content": data},
        )
        attachment_id = result.scalar_one()

    r = await client.get(_url(task_id), headers=auth_headers)
    assert [a["filename"] for a in r.json()] == ["old.doc"]
    r = await client.get(f"{_url(task_id)}/{attachment_id}/download", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.content == data
    assert r.headers["content-type"] == "application/msword"
    assert r.headers["content-disposition"].startswith("attachment;")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in r.headers["content-security-policy"]


async def test_too_big_is_refused(client, auth_headers, monkeypatch):
    monkeypatch.setattr(files, "MAX_SIZE", 100)
    task_id = await _task(client, auth_headers)
    r = await _upload(client, auth_headers, task_id, "big.pdf", PDF + b" " * 200)
    assert r.status_code == 413, r.text
    r = await _upload(client, auth_headers, task_id, "small.pdf", PDF)
    assert r.status_code == 201, r.text


async def test_at_most_max_per_task(client, auth_headers, monkeypatch):
    monkeypatch.setattr(files, "MAX_PER_TASK", 2)
    task_id = await _task(client, auth_headers)
    for name in ("a.pdf", "b.pdf"):
        assert (await _upload(client, auth_headers, task_id, name, PDF)).status_code == 201
    r = await _upload(client, auth_headers, task_id, "c.pdf", PDF)
    assert r.status_code == 409
    assert "at most 2" in r.json()["error"]["message"]


async def test_all_of_a_users_files_have_a_quota(
    client, auth_headers, other_auth_headers, monkeypatch
):
    """Without one, a single account could fill the database disk with 20
    files of 10 MB on as many tasks as it likes (#241)."""
    monkeypatch.setattr(settings, "ATTACHMENTS_MAX_BYTES_PER_USER", 2 * len(PDF))
    first, second = await _task(client, auth_headers), await _task(client, auth_headers)
    assert (await _upload(client, auth_headers, first, "a.pdf", PDF)).status_code == 201
    assert (await _upload(client, auth_headers, second, "b.pdf", PDF)).status_code == 201

    # The quota counts every task of the user, not only this one.
    r = await _upload(client, auth_headers, first, "c.pdf", PDF)
    assert r.status_code == 409, r.text
    assert "delete some" in r.json()["error"]["message"]

    # Another user's files do not count.
    other = await _task(client, other_auth_headers)
    assert (await _upload(client, other_auth_headers, other, "a.pdf", PDF)).status_code == 201

    # Deleting a file makes room again.
    attachment = (await client.get(_url(second), headers=auth_headers)).json()[0]
    r = await client.delete(f"{_url(second)}/{attachment['id']}", headers=auth_headers)
    assert r.status_code == 204
    assert (await _upload(client, auth_headers, first, "c.pdf", PDF)).status_code == 201


async def test_the_quota_holds_for_uploads_to_two_tasks_at_once(
    client, user, monkeypatch, db_engine
):
    """Each upload locks only its own task's row. Another transaction adds a
    file to another task of the user and holds the user's attachments lock:
    the upload waits for its commit and then sees the quota is used up."""
    monkeypatch.setattr(settings, "ATTACHMENTS_MAX_BYTES_PER_USER", len(PDF) + 10)
    first, second = await _task(client, user["headers"]), await _task(client, user["headers"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(:lock, :user_id)"),
            {"lock": ATTACHMENTS_LOCK, "user_id": user["id"]},
        )
        await conn.execute(
            text(
                "INSERT INTO task_attachments (task_id, filename, content_type, size, content) "
                "VALUES (:task_id, 'a.pdf', 'application/pdf', :size, :content)"
            ),
            {"task_id": second, "size": len(PDF), "content": PDF},
        )
        r = await run_after_commit_of(conn, _upload(client, user["headers"], first, "b.pdf", PDF))
    assert r.status_code == 409, r.text


@pytest.mark.parametrize(
    ("raw", "stored"),
    [
        ("../../etc/passwd.txt", "passwd.txt"),
        ("C:\\Users\\me\\report.pdf", "report.pdf"),
        ("evil\u202egpj.pdf", "evilgpj.pdf"),
        ("  spaced.pdf  ", "spaced.pdf"),
        ("a" * 300 + ".pdf", "a" * 251 + ".pdf"),
    ],
)
def test_filenames_are_cleaned(raw, stored):
    assert files.clean_filename(raw) == stored


async def test_other_users_cannot_reach_attachments(client, auth_headers, other_auth_headers):
    task_id = await _task(client, auth_headers)
    created = (await _upload(client, auth_headers, task_id, "a.pdf", PDF)).json()
    other_task = await _task(client, other_auth_headers)
    item = f"{_url(task_id)}/{created['id']}"

    assert (await client.get(_url(task_id), headers=other_auth_headers)).status_code == 404
    assert (await client.get(f"{item}/download", headers=other_auth_headers)).status_code == 404
    assert (await client.delete(item, headers=other_auth_headers)).status_code == 404
    upload = await _upload(client, other_auth_headers, task_id, "b.pdf", PDF)
    assert upload.status_code == 404
    # Through the other user's own task id: the attachment is not on it.
    r = await client.get(f"{_url(other_task)}/{created['id']}/download", headers=other_auth_headers)
    assert r.status_code == 404
    # The owner still has it.
    r = await client.get(f"{item}/download", headers=auth_headers)
    assert r.status_code == 200


async def test_deleting_the_task_deletes_its_files(client, auth_headers, db_engine):
    from sqlalchemy import text

    task_id = await _task(client, auth_headers)
    await _upload(client, auth_headers, task_id, "a.pdf", PDF)
    r = await client.delete(f"/api/v1/tasks/{task_id}", headers=auth_headers)
    assert r.status_code == 204
    async with db_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM task_attachments")) == 0


async def test_needs_a_login(client, auth_headers):
    task_id = await _task(client, auth_headers)
    r = await client.get(_url(task_id))
    assert r.status_code == 401


# --- downloads in chunks (#329) ------------------------------------------------


async def test_a_file_bigger_than_a_chunk_downloads_whole(client, auth_headers, monkeypatch):
    """The download is read DOWNLOAD_CHUNK at a time: the bytes still come
    out whole and in order, with the file's Content-Length."""
    monkeypatch.setattr(task_service, "DOWNLOAD_CHUNK", 1000)
    data = b"".join(f"line {i}\n".encode() for i in range(700))  # 5 chunks, the last short
    task_id = await _task(client, auth_headers)
    created = (await _upload(client, auth_headers, task_id, "notes.txt", data)).json()

    r = await client.get(f"{_url(task_id)}/{created['id']}/download", headers=auth_headers)

    assert r.status_code == 200
    assert r.content == data
    assert r.headers["content-length"] == str(len(data))
    assert r.headers["x-content-type-options"] == "nosniff"


async def test_a_chunk_ends_its_transaction(client, auth_headers, db_engine, monkeypatch):
    """No transaction stays open while a chunk is handed on: the session is
    rolled back after each read, so a slow client holds no connection."""
    monkeypatch.setattr(task_service, "DOWNLOAD_CHUNK", 10)
    task_id = await _task(client, auth_headers)
    created = (await _upload(client, auth_headers, task_id, "a.pdf", PDF)).json()
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)

    async with sessions() as session:
        chunks = []
        async for chunk in task_service.attachment_chunks(session, created["id"], len(PDF)):
            assert not session.in_transaction()
            chunks.append(chunk)

    assert b"".join(chunks) == PDF
    assert len(chunks) == -(-len(PDF) // 10)


async def test_a_file_deleted_during_its_download_ends_it(
    client, auth_headers, db_engine, monkeypatch
):
    monkeypatch.setattr(task_service, "DOWNLOAD_CHUNK", 10)
    task_id = await _task(client, auth_headers)
    created = (await _upload(client, auth_headers, task_id, "a.pdf", PDF)).json()
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)

    async with sessions() as session:
        chunks = task_service.attachment_chunks(session, created["id"], len(PDF))
        first = await anext(chunks)
        r = await client.delete(f"{_url(task_id)}/{created['id']}", headers=auth_headers)
        assert r.status_code == 204
        rest = [chunk async for chunk in chunks]

    assert first == PDF[:10]
    assert rest == []
