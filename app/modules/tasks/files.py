"""What a task attachment may be (#258): the checks a file passes before it
is stored. Pure functions, no database.

A file is accepted only if its extension is on the list below and its
first bytes (and, for the zip-based formats, its table of contents) are
what that format starts with. The content type stored and sent back comes
from this list, never from the client. Not accepted: anything executable or
that a browser would run (html, svg, js), archives, and Office files with
macros (.docm and the like, an OOXML file that carries vbaProject.bin, or
an OpenDocument file with LibreOffice Basic or script macros, #332),
RTF files with an embedded or linked OLE object, a field that runs a
program or fetches another file, or a remote template (#333), and the legacy
binary formats (.doc, .xls, .ppt, #262): they can hold macros too (VBA,
Excel 4.0 macro sheets, a PowerPoint project packed into the document
stream) that a signature check cannot see, so the user is asked to save
the file in the current format instead.

Office and OpenDocument files with an OLE object or ActiveX control
inside, or an embedded macro-enabled file, are refused too (#333).

A zip's local headers must match its central directory (#335): every
entry's local header sits where the directory says, under the same name,
and the entries fill the file up to the directory with no bytes left over.
Otherwise an entry the directory hides or renames (a macro module) would
pass the checks below, and LibreOffice's repair of the "damaged" file,
which reads the local headers, could still find it. That repair scans the
bytes for local header signatures, so one inside another entry's stored
bytes (a "picture" that is really a zip) that names a macro project or
module, or holds an OLE file, is refused too. Other headers hidden that way
(a workbook stored in a docx has them) start parts that are checked as the
file's own are: their XML for DDE, fields and links, and for OOXML their
.rels parts, [Content_Types].xml and names. Such a part is read up to
where its XML breaks, as a reader would read it; one that breaks before
its first element (a DOCTYPE, an encoding the parser cannot read) is
refused. An XML part, own or hidden, may start with any number of spaces
before its first element. An entry named by a Unicode
Path extra field, which Python 3.12 lists under that name and LibreOffice
does not, is refused.

Zip files are read through their central directory and local headers, the
raw bytes (for local header signatures inside entries) and the XML parts
those start (at most HIDDEN_READ_MAX bytes of the file), the first 8 bytes
of each entry and of each deflated entry hidden inside another (to find OLE
compound files), an OpenDocument's mimetype (at most MIMETYPE_MAX bytes),
an OOXML file's [Content_Types].xml (at most CONTENT_TYPES_MAX bytes) and
its .rels parts, and the XML parts scanned for fields and links (at most
XML_MAX bytes): each read is capped, so a zip bomb costs little."""

import io
import itertools
import re
import struct
import unicodedata
import zipfile
import zlib
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from typing import IO
from xml.etree import ElementTree
from xml.parsers import expat

MAX_SIZE = 10 * 1024 * 1024  # bytes, per file
MAX_PER_TASK = 20
FILENAME_MAX = 255  # task_attachments.filename is String(255)
MIMETYPE_MAX = 100
CONTENT_TYPES_MAX = 1024 * 1024  # [Content_Types].xml is a few KB at most
RELS_MAX = 1024 * 1024  # bytes, all .rels parts together; each is a few KB
ZIP_ENTRIES_MAX = 10_000  # an Office file has hundreds at most
# Bytes of names read from local headers inside other entries (#335): a
# workbook stored in a docx has a few KB of them.
HIDDEN_NAMES_MAX = 1024 * 1024
# Compressed bytes read to find the first bytes of deflated entries inside
# other entries; a few hundred each are enough for an ordinary one.
HIDDEN_DEFLATED_MAX = 1024 * 1024
_INFLATE_CHUNK = 256
# Bytes of the file read as the contents of entries hidden inside other
# entries (#372 review): an ordinary workbook stored in a docx is read once,
# so the file's own size is enough.
HIDDEN_READ_MAX = MAX_SIZE
# Bytes of XML read from one file to find fields and DDE links: far more
# than the text of any document that fits in MAX_SIZE, and a zip bomb of
# XML parts stops here.
XML_MAX = 32 * 1024 * 1024
FIELD_INSTRUCTION_MAX = 64 * 1024  # bytes; a field instruction is a line or two

try:
    import lzma

    _LZMA_ERRORS: tuple[type[Exception], ...] = (lzma.LZMAError,)
except ImportError:  # Python built without lzma: zipfile cannot read it either
    _LZMA_ERRORS = ()

# What reading a broken, encrypted or unsupported zip entry can raise: a
# damaged deflate or LZMA stream raises its own error, not BadZipFile.
_ZIP_ERRORS: tuple[type[Exception], ...] = (
    zipfile.BadZipFile,
    KeyError,
    ValueError,
    OSError,
    RuntimeError,
    EOFError,
    NotImplementedError,
    zlib.error,
    *_LZMA_ERRORS,
)

OLE2 = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # how .doc, .xls and .ppt start
ZIP = b"PK\x03\x04"


class InvalidFile(ValueError):
    """The file is not one that may be attached; the message says why."""


_MACROS = "Files with macros cannot be attached"
_EMBEDDED = (
    "Files with embedded objects cannot be attached: "
    "remove the object, or save the file as .pdf or .docx"
)
_TOO_MUCH_XML = (
    "The file has too much text to check: save it as .pdf, or split it into smaller files"
)
_LINKS = (
    "Files with links to other files or programs cannot be attached: "
    "remove them, or save the file as .pdf or .docx"
)


def _starts(*signatures: bytes) -> Callable[[bytes], bool]:
    return lambda data: data.startswith(signatures)


# A local file header: signature, version, flags, method, time, date, CRC,
# compressed size, size, name length, extra field length; then the name.
_LOCAL_HEADER = struct.Struct("<4s5H3L2H")
_DATA_DESCRIPTOR = 0x08  # flag: CRC and sizes follow the data, not the header
_UTF8_NAME = 0x800  # flag: the name is UTF-8, not code page 437
# What may follow an entry's data when its flag says so: CRC and sizes (12
# bytes, 20 with 64-bit sizes), with or without a 4-byte signature. Too few
# bytes to hide another local header (30 at least) in.
_DESCRIPTOR_SIZES = frozenset({12, 16, 20, 24})
_UNKNOWN_SIZE = 0xFFFFFFFF  # the real size is in the zip64 extra field
# An extra field that gives an entry another name. Python reads it from
# 3.12 on and lists the entry under it; LibreOffice reads the raw name.
_UNICODE_PATH = 0x7075


def _has_unicode_path(extra: bytes) -> bool:
    at = 0
    while at + 4 <= len(extra):
        tag, size = struct.unpack_from("<2H", extra, at)
        if tag == _UNICODE_PATH:
            return True
        at += 4 + size
    return False


def _local_headers_match(archive: zipfile.ZipFile, data: bytes) -> bool:
    """Whether the local headers say what the central directory says
    (#335): no entry is named by a Unicode Path field, every entry's
    local header starts where the directory says,
    with the same name, method and data descriptor flag, and the entries
    follow one another from the start of the file to the directory with
    nothing between them. No local header can then hide outside the
    directory, and none can carry a name other than the one checked."""
    infos = sorted(archive.infolist(), key=lambda info: info.header_offset)
    ends = [info.header_offset for info in infos[1:]] + [archive.start_dir]
    at = 0
    for info, next_start in zip(infos, ends, strict=True):
        if info.header_offset != at:
            return False
        # The name every check reads must be the raw one (#372 review).
        if _has_unicode_path(info.extra) or info.filename != info.orig_filename:
            return False
        header = data[at : at + _LOCAL_HEADER.size]
        if len(header) < _LOCAL_HEADER.size:
            return False
        signature, _, flags, method, _, _, _, compressed, _, name_length, extra_length = (
            _LOCAL_HEADER.unpack(header)
        )
        if (
            signature != ZIP
            or method != info.compress_type
            or (flags ^ info.flag_bits) & _DATA_DESCRIPTOR
        ):
            return False
        name_start = at + _LOCAL_HEADER.size
        raw_name = data[name_start : name_start + name_length]
        try:  # decoded as zipfile decodes the directory's name
            name = raw_name.decode("utf-8" if flags & _UTF8_NAME else "cp437")
        except UnicodeDecodeError:
            return False
        if name != info.orig_filename:
            return False
        if not flags & _DATA_DESCRIPTOR and compressed not in (
            info.compress_size,
            _UNKNOWN_SIZE,
        ):
            return False
        data_end = name_start + name_length + extra_length + info.compress_size
        left = next_start - data_end
        if left != 0 and not (flags & _DATA_DESCRIPTOR and left in _DESCRIPTOR_SIZES):
            return False
        at = next_start
    return at == archive.start_dir


# A name that _ooxml or _has_odf_macros would refuse: a VBA project, or an
# entry inside a Basic/ or Scripts/ folder.
_HIDDEN_MACRO_NAME = re.compile(
    rb"(?:^|[/\\])(?:basic|scripts)[/\\]|vbaproject\.bin\Z", re.IGNORECASE
)


def _hidden_headers_pass(data: bytes, own: set[int]) -> bool:
    """Whether the local header signatures that are not the zip's own
    entries, so inside some entry's bytes, pass (#335). Raises InvalidFile
    for one that starts an entry named like a macro project or module, or
    holding an OLE compound file: LibreOffice's repair of a zip it finds
    damaged scans the bytes for these signatures and takes each one as an
    entry. Other such headers pass: a workbook stored inside a docx has
    them, and their contents are not ones the checks below would refuse.
    False if their names come to more than HIDDEN_NAMES_MAX bytes, or
    finding the first bytes of the deflated ones takes more than
    HIDDEN_DEFLATED_MAX compressed bytes: either would take long to read.
    own: the entries' offsets."""
    budget = HIDDEN_NAMES_MAX
    deflated_budget = HIDDEN_DEFLATED_MAX
    at = data.find(ZIP)
    while at != -1:
        header = data[at : at + _LOCAL_HEADER.size]
        if at not in own and len(header) == _LOCAL_HEADER.size:
            *_, method, _, _, _, _, _, name_length, extra_length = _LOCAL_HEADER.unpack(header)
            budget -= name_length
            if budget < 0:
                return False
            name_start = at + _LOCAL_HEADER.size
            if _HIDDEN_MACRO_NAME.search(data[name_start : name_start + name_length]):
                raise InvalidFile(_MACROS)
            data_start = name_start + name_length + extra_length
            if method == zipfile.ZIP_STORED:
                start = data[data_start : data_start + len(OLE2)]
            elif method == zipfile.ZIP_DEFLATED:
                start, used = _inflated_start(data, data_start, deflated_budget)
                deflated_budget -= used
                if deflated_budget < 0:
                    return False
            else:  # neither Office nor LibreOffice reads other methods
                start = b""
            if start == OLE2:
                raise InvalidFile(_EMBEDDED)
        at = data.find(ZIP, at + 1)
    return True


def _inflated_start(data: bytes, at: int, budget: int) -> tuple[bytes, int]:
    """The first bytes (up to len(OLE2)) of the deflate stream at offset at,
    and how many compressed bytes were read for them. Reading stops past
    budget bytes; a stream that is not deflate gives what came out of it."""
    inflater = zlib.decompressobj(-zlib.MAX_WBITS)
    start = b""
    used = 0
    while len(start) < len(OLE2) and used <= budget and not inflater.eof:
        chunk = data[at + used : at + used + _INFLATE_CHUNK]
        if not chunk:
            break
        used += len(chunk)
        try:
            start += inflater.decompress(chunk, len(OLE2) - len(start))
        except zlib.error:
            break
        if inflater.unconsumed_tail:  # enough output: the rest is not needed
            break
    return start, used


def _zip_names(data: bytes) -> list[str] | None:
    """The zip's entry names; None if it cannot be read, its local headers
    do not match its central directory (#335), or two entries have the same
    name, compared as Office does (case and the slash ignored): a reader
    could then take either one, and a check the other. Raises InvalidFile
    for a macro or OLE entry hidden inside another entry's bytes."""
    if not data.startswith(ZIP):
        return None
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if not _local_headers_match(archive, data):
                return None
            names = archive.namelist()
            own = {info.header_offset for info in archive.infolist()}
    except _ZIP_ERRORS:
        return None
    # Each signature inside an entry is read on its own, so their number is
    # capped as the entries' is: 10 MB of them took 16 s to read.
    if data.count(ZIP) - len(own) > ZIP_ENTRIES_MAX:
        return None
    # InvalidFile is a ValueError: raised inside the try, it would be taken
    # for a broken zip.
    if not _hidden_headers_pass(data, own):
        return None
    if len({name.replace("\\", "/").lower() for name in names}) < len(names):
        return None
    return names


def _starts_of_entries(data: bytes, size: int = len(OLE2)) -> list[bytes] | None:
    """The first bytes of every file in the zip, read through the entry's own
    stream so that only those bytes are decompressed; None if the zip cannot
    be read (an encrypted entry among the reasons) or has more than
    ZIP_ENTRIES_MAX entries, which would take long to open one by one."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            if len(infos) > ZIP_ENTRIES_MAX:
                return None
            starts = []
            for info in infos:  # folders and tiny entries too
                with archive.open(info) as entry:
                    starts.append(entry.read(size))
            return starts
    except _ZIP_ERRORS:
        return None


def _has_ole_storage(data: bytes) -> bool | None:
    """Whether any entry is an OLE compound file: how an Office or
    OpenDocument file keeps an embedded OLE object, an ActiveX control or a
    VBA project (#333). Found by its bytes, not its name, so renaming the
    entry does not hide it. None if the zip cannot be read."""
    starts = _starts_of_entries(data)
    if starts is None:
        return None
    return any(start == OLE2 for start in starts)


def _read_entry(data: bytes, name: str, limit: int) -> bytes | None:
    """At most limit bytes of one entry, or None if it cannot be read."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            with archive.open(name) as entry:
                return entry.read(limit)
    except _ZIP_ERRORS:
        return None


# Relationship types (the last part of the Type URI, lower case) that Office
# follows to another computer when the target is external: a linked OLE
# object (the CVE-2017-0199 pattern), a template, a subdocument, a frame,
# a mail merge data source or a linked picture.
_EXTERNAL_RELATIONSHIPS = frozenset(
    {
        "oleobject",
        "attachedtemplate",
        "subdocument",
        "frame",
        # A mail merge's data source and a picture linked from elsewhere
        # (#339 review): RTF's \mailmerge and pibName are refused too.
        "mailmergesource",
        "mailmergeheadersource",
        "image",
    }
)
# Refused whatever the target: an ActiveX control and an altChunk, a part in
# another format (RTF, HTML, MHT) that Word imports, so none of the checks
# above would read it.
_ACTIVE_RELATIONSHIPS = frozenset({"control", "afchunk"})
# Refused whatever the target too: Excel's links to other workbooks or DDE
# servers, and its data connections to databases and web queries.
_LINKING_RELATIONSHIPS = frozenset({"externallink", "connections"})


def _relationships(part: bytes) -> list[tuple[str, str]] | None:
    """(type, target mode) of every relationship in a .rels part, lower
    case; None if it is not plain XML. A DOCTYPE is never in a .rels part,
    so one is refused before parsing, and with it any entity expansion."""
    if b"<!doctype" in part.lower():
        return None
    try:
        root = ElementTree.fromstring(part)
    # A declared encoding the parser does not read raises ValueError or
    # LookupError (#372 review).
    except (ElementTree.ParseError, ValueError, LookupError):
        return None
    found = []
    for element in root.iter():
        if element.tag.rsplit("}", 1)[-1] == "Relationship":
            kind = element.get("Type", "").rstrip("/").rsplit("/", 1)[-1].lower()
            found.append((kind, element.get("TargetMode", "").lower()))
    return found


def _ooxml_links(data: bytes, names: list[str]) -> str | None:
    """Why the package's relationships refuse it (_LINKS or _EMBEDDED), ""
    if they don't, None if a .rels part cannot be read or all of them come to
    more than RELS_MAX bytes (a zip bomb of .rels parts would take long)."""
    budget = RELS_MAX
    for name in names:
        if not name.lower().endswith(".rels"):
            continue
        part = _read_entry(data, name, budget + 1)
        if part is None or len(part) > budget:
            return None
        budget -= len(part)
        relationships = _relationships(part)
        if relationships is None:
            return None
        refusal = _relationships_refusal(relationships)
        if refusal:
            return refusal
    return ""


def _relationships_refusal(relationships: list[tuple[str, str]]) -> str:
    """Why these relationships refuse the package (_LINKS or _EMBEDDED), or
    "" if they don't."""
    for kind, mode in relationships:
        if kind in _ACTIVE_RELATIONSHIPS:
            return _EMBEDDED
        if kind in _LINKING_RELATIONSHIPS:
            return _LINKS
        if kind in _EXTERNAL_RELATIONSHIPS and mode == "external":
            return _LINKS
    return ""


def _content_types_refusal(lowered: bytes) -> str:
    """Why a [Content_Types].xml, in lower case, refuses the package, or ""."""
    if b"macroenabled" in lowered or b"vbaproject" in lowered:
        return _MACROS
    # An ActiveX control kept as XML only has no OLE storage to find.
    if b"activex" in lowered:
        return _EMBEDDED
    if b"externallink" in lowered or b"spreadsheetml.connections" in lowered:
        return _LINKS
    return ""


def _name_refusal(name: str) -> str:
    """Why an OOXML entry's name refuses the package, or "": ActiveX
    controls, Excel's external links and data connections."""
    lowered = name.replace("\\", "/").lower()
    if "activex/" in lowered:
        return _EMBEDDED
    if "externallinks/" in lowered or lowered.endswith("/connections.xml"):
        return _LINKS
    return ""


class _XmlScan:
    """Expat handlers for one kind of part. A handler raises InvalidFile to
    refuse the file; names come as "namespace local"."""

    def start(self, name: str, attributes: dict[str, str]) -> None:
        pass

    def end(self, name: str) -> None:
        pass

    def text(self, chars: str) -> None:
        pass

    def finish(self) -> None:
        """Called once the part has been read to its end."""


def _no_doctype(*_: object) -> None:
    # An Office or OpenDocument part never has a DOCTYPE: refusing it keeps
    # entity expansion out of the parse.
    raise expat.ExpatError("DOCTYPE")


# LookupError: a declared encoding pyexpat does not know (#372 review).
_XML_ERRORS: tuple[type[Exception], ...] = (expat.ExpatError, LookupError, *_ZIP_ERRORS)


def _scan_xml(data: bytes, names: list[str], scan: Callable[[], _XmlScan]) -> int | None:
    """Parse each named entry with a fresh scan(), reading it in chunks, and
    give what is left of XML_MAX for the parts hidden inside other entries
    (#372 review). None if an entry is not well-formed XML, has a DOCTYPE or
    cannot be read. Raises InvalidFile if all of them come to more than
    XML_MAX bytes, with a message that says so."""
    budget = XML_MAX
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for name in names:
                handlers = scan()
                parser = expat.ParserCreate(namespace_separator=" ")
                parser.buffer_text = True  # fewer, longer text callbacks
                parser.StartElementHandler = handlers.start
                parser.EndElementHandler = handlers.end
                parser.CharacterDataHandler = handlers.text
                parser.StartDoctypeDeclHandler = _no_doctype
                with archive.open(name) as entry:
                    while chunk := entry.read(64 * 1024):
                        budget -= len(chunk)
                        if budget < 0:
                            raise InvalidFile(_TOO_MUCH_XML)
                        parser.Parse(chunk, False)
                parser.Parse(b"", True)
                handlers.finish()
    except InvalidFile:  # a ValueError, raised by a handler: not a broken zip
        raise
    except _XML_ERRORS:
        return None
    return budget


# Word's namespace, transitional and strict: Word opens both.
_WORD_NAMESPACES = (
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
)


def _local(name: str, namespaces: tuple[str, ...]) -> str | None:
    """The local part of an expat name ("namespace local") in one of these
    namespaces, else None."""
    namespace, _, local = name.rpartition(" ")
    return local if namespace in namespaces else None


def _attribute(attributes: dict[str, str], local: str, namespaces: tuple[str, ...]) -> str:
    for namespace in namespaces:
        value = attributes.get(f"{namespace} {local}")
        if value is not None:
            return value
    return ""


def _xml_parts(data: bytes, names: list[str]) -> list[str] | None:
    """The entries to parse as XML: every one that starts with "<" (after a
    BOM or spaces), whatever its name, since Office finds a part through its
    relationships, not by its name. .rels parts and [Content_Types].xml are
    read on their own. None if the zip cannot be read."""
    starts = _starts_of_entries(data, 64)
    if starts is None:
        return None
    parts = []
    for name, start in zip(names, starts, strict=True):
        lowered = name.lower()
        if lowered.endswith(".rels") or lowered == "[content_types].xml":
            continue
        found = _xml_start(start, first=True)
        if found is None and len(start) == 64:
            # Only spaces so far: XML may start further on (#372 review).
            found = _entry_is_xml(data, name)
            if found is None:
                return None
        if found:
            parts.append(name)
    return parts


_BYTE_ORDER_MARKS = (b"\xef\xbb\xbf", b"\xff\xfe", b"\xfe\xff")


def _xml_start(chunk: bytes, *, first: bool) -> bool | None:
    """Whether the first byte that is not a space in this chunk opens XML;
    None if the chunk holds only spaces. UTF-16 too: NUL bytes and, at the
    start, byte order marks are dropped before looking."""
    view = chunk.replace(b"\x00", b"")
    if first:
        for mark in _BYTE_ORDER_MARKS:
            view = view.removeprefix(mark)
    view = view.lstrip()
    return view.startswith(b"<") if view else None


def _leading_xml(chunks: Iterable[bytes]) -> tuple[bool, list[bytes]]:
    """Whether a part read in chunks starts as XML, however many spaces come
    first, and the chunks read to tell."""
    head: list[bytes] = []
    for chunk in chunks:
        head.append(chunk)
        found = _xml_start(chunk, first=len(head) == 1)
        if found is not None:
            return found, head
    return False, head


def _entry_is_xml(data: bytes, name: str) -> bool | None:
    """Whether an entry that starts with spaces goes on with XML; None if it
    cannot be read. More than XML_MAX bytes of spaces are too much to check."""

    def chunks(entry: IO[bytes]) -> Iterator[bytes]:
        read = 0
        while chunk := entry.read(64 * 1024):
            read += len(chunk)
            if read > XML_MAX:
                raise InvalidFile(_TOO_MUCH_XML)
            yield chunk

    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            with archive.open(name) as entry:
                return _leading_xml(chunks(entry))[0]
    except InvalidFile:  # a ValueError: not a broken zip
        raise
    except _ZIP_ERRORS:
        return None


def _check_instruction(instruction: str) -> None:
    if len(instruction) > FIELD_INSTRUCTION_MAX:
        raise InvalidFile(_LINKS)
    if _is_linking(unicodedata.normalize("NFKC", instruction), exact=True):
        raise InvalidFile(_LINKS)


# Parts of w:mailMerge that point Word at a data source to query when it
# opens the document: the connection and the source itself. A w:query alone
# has nothing to run against (LibreOffice writes one into documents made
# from some of its templates) and passes.
_WORD_MAIL_MERGE_SOURCES = frozenset({"connectString", "dataSource"})


class _WordFields(_XmlScan):
    """Word's fields: w:fldSimple with its w:instr, and complex fields whose
    instruction is the w:instrText of the runs between a w:fldChar begin and
    separate (or end). Each instruction is checked against the allowlist of
    field types. A field inside another's instruction is checked on its
    own, and refused where it comes before the outer field's type, since
    its result could make up that type (QUOTE)."""

    def __init__(self) -> None:
        # One entry per open complex field: its instruction so far, or None
        # once the instruction is over.
        self.fields: list[list[str] | None] = []
        self.instruction_text: list[str] | None = None
        # Characters in the open instruction so far, capped like an RTF one.
        self.length = 0

    def start(self, name: str, attributes: dict[str, str]) -> None:
        local = _local(name, _WORD_NAMESPACES)
        if local is None:
            return
        if local == "fldSimple":
            _check_instruction(_attribute(attributes, "instr", _WORD_NAMESPACES))
        elif local in _WORD_MAIL_MERGE_SOURCES:
            raise InvalidFile(_LINKS)
        elif local == "fldChar":
            kind = _attribute(attributes, "fldCharType", _WORD_NAMESPACES)
            if kind == "begin":
                outer = self.fields[-1] if self.fields else None
                # A field inside another's instruction (IF with MERGEFIELD) is
                # fine once the outer type is known; one that would make up
                # the type (the QUOTE trick) is refused.
                if outer is not None and _field_type("".join(outer)) in (None, ""):
                    raise InvalidFile(_LINKS)
                self.fields.append([])
                self.length = 0
            elif kind in ("separate", "end") and self.fields:
                instruction = self.fields[-1]
                if instruction is not None:
                    _check_instruction("".join(instruction))
                    self.fields[-1] = None
                if kind == "end":
                    self.fields.pop()
        elif local in ("instrText", "delInstrText"):
            self.instruction_text = []
            if not self.fields or self.fields[-1] is None:
                self.length = 0  # checked alone, so counted alone

    def end(self, name: str) -> None:
        local = _local(name, _WORD_NAMESPACES)
        if local in ("instrText", "delInstrText") and self.instruction_text is not None:
            text = "".join(self.instruction_text)
            self.instruction_text = None
            if self.fields and self.fields[-1] is not None:
                self.fields[-1].append(text)
            else:  # an instruction with no field around it: checked alone
                _check_instruction(text)

    def text(self, chars: str) -> None:
        if self.instruction_text is not None:
            self.length += len(chars)
            if self.length > FIELD_INSTRUCTION_MAX:
                raise InvalidFile(_LINKS)
            self.instruction_text.append(chars)

    def finish(self) -> None:
        # A field left open at the end of the part: its instruction so far.
        for instruction in self.fields:
            if instruction is not None:
                _check_instruction("".join(instruction))


# Excel's namespace, transitional and strict.
_EXCEL_NAMESPACES = (
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "http://purl.oclc.org/ooxml/spreadsheetml/main",
)
# A string literal in a formula ("" is a quote inside it), taken out first.
_FORMULA_STRING = re.compile(r'"(?:[^"]|"")*"')
# A reference to another workbook: [book.xlsx]Sheet1!A1 or
# 'C:\path\[book.xlsx]Sheet 1'!A1 or 'file:///...'#$Sheet1.A1 (ODF).
_FORMULA_OTHER_BOOK = re.compile(r"\[[^\[\]]+\][\w.]+!|'[^']*\[[^\]']*\][^']*'!|'[^']*'#")
# Functions that fetch from elsewhere when the sheet is calculated: a web
# address, a real-time data server, a picture by its address, DDE in ODF.
_FORMULA_FETCHING = re.compile(r"\b(?:_xlfn\.)?(?:WEBSERVICE|RTD|IMAGE|DDE)\s*\(", re.IGNORECASE)


def _formula_links(formula: str) -> bool:
    """Whether a spreadsheet formula links to another program (DDE:
    app|topic!item), another workbook or a web address."""
    code = _FORMULA_STRING.sub('""', formula)
    return "|" in code or bool(_FORMULA_OTHER_BOOK.search(code) or _FORMULA_FETCHING.search(code))


class _ExcelFormulas(_XmlScan):
    """The formulas of an Excel workbook: cell formulas (f) and defined
    names, checked by _formula_links."""

    def __init__(self) -> None:
        self.formula: list[str] | None = None
        self.length = 0

    def start(self, name: str, attributes: dict[str, str]) -> None:
        if _local(name, _EXCEL_NAMESPACES) in ("f", "definedName"):
            self.formula = []
            self.length = 0

    def end(self, name: str) -> None:
        if _local(name, _EXCEL_NAMESPACES) in ("f", "definedName") and self.formula is not None:
            formula, self.formula = "".join(self.formula), None
            if _formula_links(formula):
                raise InvalidFile(_LINKS)

    def text(self, chars: str) -> None:
        if self.formula is not None:
            self.length += len(chars)
            if self.length > FIELD_INSTRUCTION_MAX:
                raise InvalidFile(_LINKS)
            self.formula.append(chars)


# The only elements the two scans below act on, by full expat name: every
# other element is skipped with one set lookup, which keeps a part of
# millions of runs fast.
_OFFICE_ELEMENTS = frozenset(
    f"{namespace} {local}"
    for namespaces, locals_ in (
        (
            _WORD_NAMESPACES,
            ("fldSimple", "fldChar", "instrText", "delInstrText", *_WORD_MAIL_MERGE_SOURCES),
        ),
        (_EXCEL_NAMESPACES, ("f", "definedName")),
    )
    for namespace in namespaces
    for local in locals_
)


class _OfficeScan(_XmlScan):
    """Word fields and Excel formulas, in one pass over a part."""

    def __init__(self) -> None:
        self.word = _WordFields()
        self.excel = _ExcelFormulas()

    def start(self, name: str, attributes: dict[str, str]) -> None:
        if name in _OFFICE_ELEMENTS:
            self.word.start(name, attributes)
            self.excel.start(name, attributes)

    def end(self, name: str) -> None:
        if name in _OFFICE_ELEMENTS:
            self.word.end(name)
            self.excel.end(name)

    def text(self, chars: str) -> None:
        if self.word.instruction_text is not None:
            self.word.text(chars)
        if self.excel.formula is not None:
            self.excel.text(chars)

    def finish(self) -> None:
        self.word.finish()
        self.excel.finish()


# OpenDocument elements that link to another program (DDE) or pull a
# section, table or cell range from another file.
_ODF_LINKING_ELEMENTS = frozenset({"section-source", "table-source", "cell-range-source"})
# OpenDocument elements whose xlink:href LibreOffice follows to load an
# object, a frame or a picture (#339 review). Inside the file such an
# address is relative ("./Object 1", "Pictures/a.png"); an absolute one, with
# a scheme, a drive or a leading slash, or one that climbs out with "..",
# is another file.
_ODF_LOADED_ELEMENTS = frozenset(
    {
        "object",
        "object-ole",
        "floating-frame",
        "image",
        "plugin",
        "applet",
        "fill-image",
        "background-image",
    }
)


def _is_outside(href: str) -> bool:
    href = href.strip().replace("\\", "/")
    return ":" in href or href.startswith("/") or ".." in href.split("/")


class _OdfLinks(_XmlScan):
    """Matched by local name in any namespace: LibreOffice reads other
    versions of the OpenDocument namespaces (text:1.2, openoffice's) as 1.0."""

    def start(self, name: str, attributes: dict[str, str]) -> None:
        for qualified in (name, *attributes):
            local = qualified.rpartition(" ")[2]
            if local.startswith("dde-") or local in _ODF_LINKING_ELEMENTS:
                raise InvalidFile(_LINKS)
        loads = name.rpartition(" ")[2] in _ODF_LOADED_ELEMENTS
        for qualified, value in attributes.items():
            local = qualified.rpartition(" ")[2]
            if local == "formula" and _formula_links(value):
                raise InvalidFile(_LINKS)
            if loads and local == "href" and _is_outside(value):
                raise InvalidFile(_LINKS)


@dataclass(frozen=True)
class _HiddenEntry:
    """An entry that a local header inside another entry's bytes starts."""

    name: str
    method: int
    start: int  # where its data starts
    # How far a stored entry's data may run: the larger of its two sizes,
    # since a repair may go by either; None if the header gives none.
    size: int | None


class _OverBudget(Exception):
    """More of the file would be read for hidden entries than allowed."""


class _HiddenBudget:
    def __init__(self, xml: int) -> None:
        self.read = HIDDEN_READ_MAX
        self.xml = xml  # what the file's own parts left of XML_MAX

    def take(self, size: int) -> None:
        self.read -= size
        if self.read < 0:
            raise _OverBudget


_HIDDEN_CHUNK = 64 * 1024


def _hidden_entries(data: bytes) -> list[_HiddenEntry] | None:
    """The entries that local header signatures inside other entries start
    (#372 review); None if the zip cannot be read. Called after _zip_names,
    which caps how many there are and how long their names are."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            own = {info.header_offset for info in archive.infolist()}
    except _ZIP_ERRORS:
        return None
    found = []
    at = data.find(ZIP)
    while at != -1:
        header = data[at : at + _LOCAL_HEADER.size]
        if at not in own and len(header) == _LOCAL_HEADER.size:
            _, _, flags, method, _, _, _, compressed, size, name_length, extra_length = (
                _LOCAL_HEADER.unpack(header)
            )
            name_start = at + _LOCAL_HEADER.size
            raw_name = data[name_start : name_start + name_length]
            name = raw_name.decode("utf-8" if flags & _UTF8_NAME else "cp437", errors="replace")
            longest = max(compressed, size)
            known = not flags & _DATA_DESCRIPTOR and longest not in (0, _UNKNOWN_SIZE)
            found.append(
                _HiddenEntry(
                    name,
                    method,
                    name_start + name_length + extra_length,
                    longest if known else None,
                )
            )
        at = data.find(ZIP, at + 1)
    return found


def _hidden_chunks(data: bytes, entry: _HiddenEntry, budget: _HiddenBudget) -> Iterator[bytes]:
    """The contents of a hidden entry, in chunks; the first one small, so
    that an entry that is not XML costs little to look at. A stored entry
    without a size runs to the end of the file: its reader stops where the
    XML breaks, not at bytes that look like the next record, which UTF-16
    text can hold. A deflated one ends with its stream, or where it breaks."""
    first = _INFLATE_CHUNK
    if entry.method == zipfile.ZIP_STORED:
        end = len(data) if entry.size is None else min(len(data), entry.start + entry.size)
        at = entry.start
        while at < end:
            chunk = data[at : min(end, at + (first if at == entry.start else _HIDDEN_CHUNK))]
            budget.take(len(chunk))
            yield chunk
            at += len(chunk)
    elif entry.method == zipfile.ZIP_DEFLATED:
        inflater = zlib.decompressobj(-zlib.MAX_WBITS)
        at = entry.start
        pending = b""
        while not inflater.eof:
            if not pending:
                if at >= len(data):
                    return
                pending = data[at : at + (first if at == entry.start else _HIDDEN_CHUNK)]
                at += len(pending)
                budget.take(len(pending))
            try:
                out = inflater.decompress(pending, _HIDDEN_CHUNK)
            except zlib.error:
                return
            pending = inflater.unconsumed_tail
            if out:
                yield out


def _scan_hidden(
    chunks: Iterable[bytes], handlers: _XmlScan, budget: _HiddenBudget, *, stored: bool
) -> bool:
    """Parse a hidden part with handlers, as _scan_xml parses an entry.
    False if it breaks before its first element: a DOCTYPE (an entity could
    carry what the handlers look for) or an encoding the parser cannot read,
    which another reader might. Once an element has started, a part that is
    not well-formed is read up to where it breaks, as a reader would read
    it, and a field left open there is checked. The bytes after the break
    go back to the budget (for a stored part, to the read budget too): a
    part without a size is read to where its XML breaks, not in whole
    chunks."""
    started = False
    fed = 0

    def start(name: str, attributes: dict[str, str]) -> None:
        nonlocal started
        started = True
        handlers.start(name, attributes)

    parser = expat.ParserCreate(namespace_separator=" ")
    parser.buffer_text = True
    parser.StartElementHandler = start
    parser.EndElementHandler = handlers.end
    parser.CharacterDataHandler = handlers.text
    parser.StartDoctypeDeclHandler = _no_doctype
    try:
        for chunk in chunks:
            budget.xml -= len(chunk)
            if budget.xml < 0:
                raise InvalidFile(_TOO_MUCH_XML)
            fed += len(chunk)
            parser.Parse(chunk, False)
        parser.Parse(b"", True)
    except InvalidFile:  # a ValueError, raised by a handler
        raise
    # A declared encoding that pyexpat does not read raises ValueError or
    # LookupError, not ExpatError.
    except (expat.ExpatError, ValueError, LookupError):
        if not started:
            return False
        unused = max(0, fed - max(0, parser.ErrorByteIndex))
        budget.xml += unused
        if stored:
            budget.read += unused
    handlers.finish()
    return True


class _TypesScan(_XmlScan):
    """A [Content_Types].xml read as a stream: each Default and Override is
    checked by its attribute values, so character references in them do not
    hide a macro-enabled type."""

    def start(self, name: str, attributes: dict[str, str]) -> None:
        for value in attributes.values():
            refusal = _content_types_refusal(value.lower().encode())
            if refusal:
                raise InvalidFile(refusal)


class _RelsScan(_XmlScan):
    """A .rels part read as a stream: each relationship is checked as it
    comes, so one before a break in the part still counts."""

    def start(self, name: str, attributes: dict[str, str]) -> None:
        if name.rpartition(" ")[2] == "Relationship":
            kind = attributes.get("Type", "").rstrip("/").rsplit("/", 1)[-1].lower()
            refusal = _relationships_refusal([(kind, attributes.get("TargetMode", "").lower())])
            if refusal:
                raise InvalidFile(refusal)


def _hidden_parts_pass(
    data: bytes, scan: Callable[[], _XmlScan], *, ooxml: bool, xml_budget: int
) -> bool:
    """Whether the document parts hidden inside other entries pass the
    checks the file's own parts pass (#372 review): LibreOffice's repair of
    a zip it finds damaged reads every local header it finds, so a "picture"
    that is really a zip could bring its own content.xml with a DDE link.
    Each XML part is parsed with scan(); for OOXML, .rels parts and
    [Content_Types].xml are read as the file's own are, and the names are
    checked too. Raises InvalidFile to refuse; False if the zip cannot be
    read or more than HIDDEN_READ_MAX bytes would be read."""
    entries = _hidden_entries(data)
    if entries is None:
        return False
    budget = _HiddenBudget(xml_budget)
    try:
        for entry in entries:
            if ooxml:
                refusal = _name_refusal(entry.name)
                if refusal:
                    raise InvalidFile(refusal)
            lowered = entry.name.replace("\\", "/").lower()
            is_rels = ooxml and lowered.endswith(".rels")
            is_types = ooxml and lowered.rsplit("/", 1)[-1] == "[content_types].xml"
            chunks = _hidden_chunks(data, entry, budget)
            is_xml, head = _leading_xml(chunks)
            if not (is_rels or is_types or is_xml):
                continue
            contents = itertools.chain(head, chunks)
            handlers = _TypesScan() if is_types else _RelsScan() if is_rels else scan()
            stored = entry.method == zipfile.ZIP_STORED
            if not _scan_hidden(contents, handlers, budget, stored=stored):
                return False
    except _OverBudget:
        return False
    return True


def _ooxml(folder: str) -> Callable[[bytes], bool]:
    """A Word, Excel or PowerPoint file of 2007 and later: a zip with
    [Content_Types].xml and its part folder, no macro project, no part with a
    macro-enabled content type (such as an embedded .xlsm, #333), no OLE
    object, ActiveX control or altChunk in it, and no linked OLE object,
    template, subdocument or frame on another computer. Word fields are
    read as RTF ones are (DDE and the rest refused), and Excel's external
    links (other workbooks, DDE) and data connections are refused. A
    chart's data, an embedded .xlsx, is not an OLE object and passes, and so
    do hyperlinks."""

    def check(data: bytes) -> bool:
        names = _zip_names(data)
        if names is None or "[Content_Types].xml" not in names:
            return False
        if any(name.lower().endswith("vbaproject.bin") for name in names):
            raise InvalidFile(_MACROS)
        content_types = _read_entry(data, "[Content_Types].xml", CONTENT_TYPES_MAX + 1)
        if content_types is None or len(content_types) > CONTENT_TYPES_MAX:
            return False
        refusal = _content_types_refusal(content_types.lower())
        if refusal:
            raise InvalidFile(refusal)
        for name in names:
            refusal = _name_refusal(name)
            if refusal:
                raise InvalidFile(refusal)
        links = _ooxml_links(data, names)
        if links is None:
            return False
        if links:
            raise InvalidFile(links)
        ole = _has_ole_storage(data)
        if ole is None:
            return False
        if ole:
            raise InvalidFile(_EMBEDDED)
        parts = _xml_parts(data, names)
        xml_left = None if parts is None else _scan_xml(data, parts, _OfficeScan)
        if xml_left is None:
            return False
        if not _hidden_parts_pass(data, _OfficeScan, ooxml=True, xml_budget=xml_left):
            return False
        return any(name.startswith(folder) for name in names)

    return check


# Folders where an OpenDocument file keeps its macros (#332): Basic modules
# and dialogs under Basic/, Python, JavaScript and BeanShell under Scripts/.
# An object embedded in the document (Object 1/...) can have its own.
_ODF_MACRO_FOLDERS = frozenset({"basic", "scripts"})


def _has_odf_macros(names: list[str]) -> bool:
    """Whether any entry lies inside a macro folder, at any depth. Read from
    the names alone: the folder entry is enough, its contents do not matter."""
    for name in names:
        folders = name.replace("\\", "/").lower().split("/")[:-1]
        if _ODF_MACRO_FOLDERS.intersection(folders):
            return True
    return False


def _opendocument(mimetype: str) -> Callable[[bytes], bool]:
    """An OpenDocument file: a zip whose "mimetype" entry names the type, no
    macros, no OLE object, and no DDE link or section, table or cell range
    pulled from another file in its content or styles (also of an object
    embedded in it, Object 1/content.xml and the like)."""

    def check(data: bytes) -> bool:
        names = _zip_names(data)
        if names is None or "mimetype" not in names:
            return False
        if _has_odf_macros(names):
            raise InvalidFile(_MACROS)
        ole = _has_ole_storage(data)
        if ole is None:
            return False
        if ole:
            raise InvalidFile(_EMBEDDED)
        parts = _xml_parts(data, names)
        xml_left = None if parts is None else _scan_xml(data, parts, _OdfLinks)
        if xml_left is None:
            return False
        if not _hidden_parts_pass(data, _OdfLinks, ooxml=False, xml_budget=xml_left):
            return False
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                with archive.open("mimetype") as entry:
                    found = entry.read(MIMETYPE_MAX)
        except _ZIP_ERRORS:
            return False
        return found == mimetype.encode()

    return check


# A control word that starts with "obj", in any case. Matched anywhere, even
# after another backslash: telling an escaped "\\" from the last raw byte of
# \bin data before a control word would take a full RTF parser.
_RTF_OBJECT_WORD = re.compile(rb"\\[Oo][Bb][Jj]")


# Where a field's instruction starts. Matched in any case, like \obj.
_RTF_FIELD_INSTRUCTION = re.compile(rb"\\fldinst(?![A-Za-z])", re.IGNORECASE)
# Control words that make Word open another file, maybe on another computer:
# the document template, a mail merge data source and a subdocument.
_RTF_LINKING_WORDS = re.compile(
    rb"\\(?:template|mailmerge|mmdatasource|mmconnectstr|subdocument)(?![A-Za-z])",
    re.IGNORECASE,
)
# A shape property's name ({\sn pibName}): pibName is a picture linked from
# another file. The name is read with hex escapes decoded and control words
# and spaces dropped.
_RTF_SHAPE_PROPERTY = re.compile(rb"\\sn(?![A-Za-z])([^{}]{0,256})\}", re.IGNORECASE)
_RTF_HEX = re.compile(rb"\\'([0-9A-Fa-f]{2})")
_RTF_CONTROL_WORD = re.compile(rb"\\[A-Za-z]+-?\d* ?")


def _has_linked_picture(data: bytes) -> bool:
    for match in _RTF_SHAPE_PROPERTY.finditer(data):
        name = _RTF_HEX.sub(lambda hex_escape: bytes([int(hex_escape[1], 16)]), match[1])
        name = _RTF_CONTROL_WORD.sub(b"", name)
        if b"".join(name.split()).lower() == b"pibname":
            return True
    return False


# One RTF token: a control word with its number, a hex escape, a control
# symbol, a brace, or a run of text.
_RTF_TOKEN = re.compile(
    rb"\\([A-Za-z]+)(-?\d+)? ?|\\'([0-9A-Fa-f]{2})|\\(.)|([{}])|([^\\{}]+)", re.DOTALL
)
# Field types that may stand first in an instruction: the ones Word writes for
# page numbers, links, tables of contents, references, dates, document
# properties, mail merge and forms. Any other first word refuses the file, so
# an instruction read differently from Word is refused, not let through. Not
# here: DDE and DDEAUTO (start a program), INCLUDE, INCLUDEPICTURE,
# INCLUDETEXT, IMPORT, LINK, DATABASE, RD and EMBED (fetch another file or
# object), MACROBUTTON and PRINT (run a macro, send printer codes).
_RTF_FIELD_TYPES = frozenset(
    """
    ADDIN ADDRESSBLOCK ADVANCE ASK AUTHOR AUTONUM AUTONUMLGL AUTONUMOUT AUTOTEXT
    AUTOTEXTLIST BARCODE BIBLIOGRAPHY BIDIOUTLINE CITATION COMMENTS COMPARE
    CREATEDATE DATE DISPLAYBARCODE DOCPROPERTY DOCVARIABLE EDITTIME EQ FILENAME
    FILESIZE FILLIN FORMCHECKBOX FORMDROPDOWN FORMTEXT GLOSSARY GOTOBUTTON
    GREETINGLINE HYPERLINK IF INDEX INFO KEYWORDS LASTSAVEDBY LISTNUM MERGEBARCODE
    MERGEFIELD MERGEREC MERGESEQ NEXT NEXTIF NOTEREF NUMCHARS NUMPAGES NUMWORDS
    PAGE PAGEREF PRINTDATE PRIVATE QUOTE REF REVNUM SAVEDATE SECTION SECTIONPAGES
    SEQ SET SHAPE SKIPIF STYLEREF SUBJECT SYMBOL TA TC TEMPLATE TIME TITLE TOA TOC
    USERADDRESS USERINITIALS USERNAME XE
    """.split()
)
# The field types above that are not allowed, refused wherever they stand as
# a word of their own, in case a word that Word skips came first.
_RTF_RUNNING_FIELDS = frozenset(
    "DDE DDEAUTO INCLUDE INCLUDEPICTURE INCLUDETEXT IMPORT LINK DATABASE RD EMBED"
    " MACROBUTTON".split()
)
# Destinations: a group that starts with one of these is not instruction
# text. \pict (picture data) is skipped, as Word skips it; any other
# destination inside an instruction refuses the file. A group that starts
# with \* (an ignorable destination) is skipped too.
_RTF_SKIPPED_DESTINATIONS = frozenset({b"pict"})
_RTF_DESTINATIONS = frozenset(
    b"""
    annotation atnauthor atndate atnicn atnid atnparent atnref atntime atrfend
    atrfstart author bkmkend bkmkstart buptim category colortbl comment company
    creatim datafield do doccomm docvar dptxbxtext falt ffdeftext ffentrymcr
    ffexitmcr ffformat ffhelptext ffl ffname ffstattext field fldinst fldrslt
    fonttbl footer footerf footerl footerr footnote formfield ftncn ftnsep ftnsepc
    generator header headerf headerl headerr hlinkbase info keywords leveltext
    levelnumbers listtable listoverridetable listtext manager mmathpr nextfile
    nonshppict object operator pgdsctbl pict pntext pntxta pntxtb printim private
    result revtbl revtim rsidtbl rxe shp shpinst shppict shprslt shptxt sn sp
    stylesheet subject sv tc template title txe ud upr userprops xe xmlnstbl
    """.split()
)
# \uc with its number: how many fallback characters follow each \u.
_RTF_UC = re.compile(rb"\\uc(?![A-Za-z])(-?\d*)", re.IGNORECASE)


def _field_instruction(data: bytes, pos: int, uc_is_one: bool) -> tuple[str, int]:
    """The text of the field instruction that starts at pos, read up to the
    end of its group: hex escapes and \\u characters decoded, and the text of
    ignorable destinations ({\\* ...}) and pictures left out, as Word leaves
    it out. A \\u is read only where every \\uc in the file is 1 (uc_is_one)
    and one plain character or hex escape follows it, so the fallback that
    Word skips is never in doubt.
    Raises InvalidFile for what would make the instruction unreadable: a
    field or instruction inside it (QUOTE fields can compute the type), any
    other destination, raw \\bin data, a broken escape, a \\u that breaks the
    rule above, or an instruction longer than FIELD_INSTRUCTION_MAX bytes.
    Returns the text and the position where reading stopped."""
    text: list[str] = []
    # One entry per open group: whether its text is left out.
    skipping = [False]
    group_start = False
    fallback = False  # a \u was just read: its one fallback character is next
    end = pos + FIELD_INSTRUCTION_MAX
    while pos < len(data):
        if pos > end:
            raise InvalidFile(_LINKS)
        token = _RTF_TOKEN.match(data, pos)
        if token is None:  # a backslash at the very end
            raise InvalidFile(_LINKS)
        pos = token.end()
        word, number, hex_digits, symbol, brace, run = token.groups()
        opens_group, group_start = group_start, False
        if fallback:
            fallback = False
            if hex_digits is not None:
                continue
            if run is None:
                raise InvalidFile(_LINKS)
            run = run[1:]
            if not run:
                continue
        if brace is not None:
            if brace == b"{":
                skipping.append(skipping[-1])
                group_start = True
                continue
            skipping.pop()
            if not skipping:
                break
            continue
        if word is not None:
            name = word.lower()
            if name in (b"field", b"fldinst", b"bin"):
                raise InvalidFile(_LINKS)
            if name in _RTF_SKIPPED_DESTINATIONS:
                skipping[-1] = True
                continue
            if name in _RTF_DESTINATIONS and not skipping[-1]:
                raise InvalidFile(_LINKS)
        if symbol == b"*":
            if not opens_group:
                raise InvalidFile(_LINKS)
            skipping[-1] = True
            continue
        if run is not None:
            if not skipping[-1]:
                text.append(run.decode("latin-1"))
        elif word is not None:
            if name == b"uc" and number not in (None, b"1"):
                raise InvalidFile(_LINKS)
            if name == b"u":
                if not uc_is_one or number is None:
                    raise InvalidFile(_LINKS)
                fallback = True
                if not skipping[-1]:
                    text.append(chr(int(number) % 0x10000))
        elif skipping[-1]:
            continue
        elif hex_digits is not None:
            text.append(chr(int(hex_digits, 16)))
        elif symbol == b"'":  # \' without two hex digits
            raise InvalidFile(_LINKS)
        elif symbol in (b"\\", b"{", b"}"):
            text.append(symbol.decode())
    return "".join(text), pos


def _field_type(instruction: str) -> str | None:
    """The field type, upper case: the first word, up to a switch or quote.
    "" for an empty instruction, "=" for a formula, None if the instruction
    starts with a quote or backslash, which no field type does."""
    words = instruction.upper().split()
    if not words:
        return ""
    if words[0].startswith(('"', "\\")):
        return None
    first = re.split(r'[\\"]', words[0])[0]
    return "=" if first.startswith("=") else first


def _is_linking(instruction: str, *, exact: bool = False) -> bool:
    """Whether a field with this instruction may run a program or fetch a
    file: its type is not on the allowlist (an empty instruction and a
    formula are fine), or, unless exact, one of its words is a refused field
    type. Word XML gives the instruction exactly as Word reads it, so there
    (exact) the type decides: a citation titled "Link Prediction" passes.
    RTF is read with less certainty, so any refused word there refuses."""
    kind = _field_type(instruction)
    if kind is None:
        return True
    if kind not in ("", "=") and kind not in _RTF_FIELD_TYPES:
        return True
    if exact and kind not in ("", "="):
        return False
    return any(word in _RTF_RUNNING_FIELDS for word in instruction.upper().split())


def _has_linking_field(data: bytes) -> bool:
    uc_is_one = all(number in (b"", b"1") for number in _RTF_UC.findall(data))
    done = 0
    for match in _RTF_FIELD_INSTRUCTION.finditer(data):
        # A match inside text already read (an escaped "\\fldinst") was a
        # token of that read: a real \fldinst there would have refused the
        # file. Skipping it keeps the scan linear.
        if match.start() < done:
            continue
        text, done = _field_instruction(data, match.end(), uc_is_one)
        if _is_linking(unicodedata.normalize("NFKC", text)):
            return True
    return False


def _rtf(data: bytes) -> bool:
    """An RTF file with no OLE object in it (#333). Every control word of an
    embedded or linked object starts with "obj" (\\object, \\objemb, \\objdata,
    \\objlink and the rest), so any such word refuses the file, whatever its
    case and wherever it stands (in \\bin data or after an escaped backslash
    too, so the text "\\\\object" is refused as well). Pictures (\\pict) and
    Word's \\datastore, the store of custom XML that Word writes into most
    files it saves, are not objects and pass.

    Also refused: fields that start a program or fetch another file (DDE,
    INCLUDEPICTURE and the rest: any field type not in _RTF_FIELD_TYPES),
    and what makes Word open another file, maybe on another computer: a
    \\template, a mail merge data source, a subdocument, a shape's linked
    picture. Fields such as PAGE or HYPERLINK pass."""
    if not data.startswith(b"{\\rtf"):
        return False
    # RTF readers skip CR and LF, and some skip NUL; Word may do so inside a
    # control word too, so look through them. A backslash, a line break and
    # then "object" is refused as well.
    data = data.translate(None, b"\r\n\x00")
    if _RTF_OBJECT_WORD.search(data):
        raise InvalidFile(_EMBEDDED)
    if _RTF_LINKING_WORDS.search(data) or _has_linked_picture(data) or _has_linking_field(data):
        raise InvalidFile(_LINKS)
    return True


def _text(data: bytes) -> bool:
    """UTF-8 text (a BOM is fine) without NUL bytes."""
    if b"\x00" in data:
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


@dataclass(frozen=True)
class Kind:
    content_type: str
    check: Callable[[bytes], bool]


_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
_ODT = "application/vnd.oasis.opendocument.text"
_ODS = "application/vnd.oasis.opendocument.spreadsheet"
_ODP = "application/vnd.oasis.opendocument.presentation"

KINDS: dict[str, Kind] = {
    "pdf": Kind("application/pdf", _starts(b"%PDF-")),
    "docx": Kind(_DOCX, _ooxml("word/")),
    "xlsx": Kind(_XLSX, _ooxml("xl/")),
    "pptx": Kind(_PPTX, _ooxml("ppt/")),
    "odt": Kind(_ODT, _opendocument(_ODT)),
    "ods": Kind(_ODS, _opendocument(_ODS)),
    "odp": Kind(_ODP, _opendocument(_ODP)),
    "rtf": Kind("application/rtf", _rtf),
    "txt": Kind("text/plain; charset=utf-8", _text),
    "csv": Kind("text/csv; charset=utf-8", _text),
    "md": Kind("text/markdown; charset=utf-8", _text),
    "png": Kind("image/png", _starts(b"\x89PNG\r\n\x1a\n")),
    "jpg": Kind("image/jpeg", _starts(b"\xff\xd8\xff")),
    "jpeg": Kind("image/jpeg", _starts(b"\xff\xd8\xff")),
    "gif": Kind("image/gif", _starts(b"GIF87a", b"GIF89a")),
    "webp": Kind("image/webp", lambda data: data[:4] == b"RIFF" and data[8:12] == b"WEBP"),
}

ALLOWED_EXTENSIONS = tuple(sorted(KINDS))

# The legacy binary formats and the format to save them in instead (#262).
LEGACY_OFFICE = {"doc": "docx", "xls": "xlsx", "ppt": "pptx"}


def clean_filename(raw: str) -> str:
    """The name to store: the last part of any path, without control or
    format characters, trimmed; at most FILENAME_MAX characters with the
    extension kept. Raises InvalidFile if nothing usable is left."""
    name = raw.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if unicodedata.category(ch)[0] != "C").strip()
    name = name.strip(". ")
    if not name or "." not in name:
        raise InvalidFile("The file name needs an extension, such as .pdf")
    if len(name) > FILENAME_MAX:
        stem, ext = name.rsplit(".", 1)
        name = f"{stem[: FILENAME_MAX - len(ext) - 1]}.{ext}"
    return name


def extension(filename: str) -> str:
    return filename.rsplit(".", 1)[-1].lower()


def check_file(filename: str, data: bytes) -> str:
    """The content type to store for this file. Raises InvalidFile if the
    file is empty, too big, of a type not on the list (a legacy Office
    format among them), or not what its extension says."""
    if not data:
        raise InvalidFile("The file is empty")
    if len(data) > MAX_SIZE:
        raise InvalidFile(f"The file is bigger than {MAX_SIZE // (1024 * 1024)} MB")
    ext = extension(filename)
    if ext in LEGACY_OFFICE:
        raise InvalidFile(
            f"Old .{ext} files can carry macros that cannot be checked: "
            f"save the file as .{LEGACY_OFFICE[ext]} and attach that"
        )
    kind = KINDS.get(ext)
    if kind is None:
        raise InvalidFile("This type of file cannot be attached")
    if not kind.check(data):
        raise InvalidFile(f"The file is not a valid .{ext} file")
    return kind.content_type
