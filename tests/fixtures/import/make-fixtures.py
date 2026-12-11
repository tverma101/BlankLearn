#!/usr/bin/env python3
"""Regenerate the import fixtures in this directory (stdlib only).

Writes:
  anki-bio.apkg        a real Anki export shape: zip + SQLite collection
                       (schema 11: col.models/col.decks JSON, notes, cards),
                       a media JSON map and one media file.
  obsidian-vault.zip   a vault-style zip of Markdown files and folders.
  quizlet-export.txt   Quizlet "Export" text (tab between term and
                       definition, newline between cards).

Run: python3 tests/fixtures/import/make-fixtures.py
"""
import io
import json
import sqlite3
import zipfile
from pathlib import Path

HERE = Path(__file__).parent
ZIP_DATE = (2024, 1, 1, 0, 0, 0)


def zip_bytes(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            info = zipfile.ZipInfo(name, ZIP_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, data)
    return buf.getvalue()


def make_anki():
    db = sqlite3.connect(":memory:")
    db.executescript(
        """
        CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null,
          scm integer not null, ver integer not null, dty integer not null, usn integer not null,
          ls integer not null, conf text not null, models text not null, decks text not null,
          dconf text not null, tags text not null);
        CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null,
          mod integer not null, usn integer not null, flds text not null, sfld text not null,
          csum integer not null, flags integer not null, data text not null);
        CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null,
          ord integer not null, mod integer not null, usn integer not null, type integer not null,
          queue integer not null, due integer not null, ivl integer not null, factor integer not null,
          reps integer not null, lapses integer not null, left integer not null, odue integer not null,
          odid integer not null, flags integer not null, data text not null);
        CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null,
          ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null,
          time integer not null, type integer not null);
        """
    )
    basic_id, cloze_id = 1600000000001, 1600000000002
    models = {
        str(basic_id): {
            "id": basic_id, "name": "Basic", "type": 0, "mod": 1700000000000, "usn": -1,
            "sortf": 0, "did": 1700000000001, "css": ".card{}",
            "flds": [{"name": "Front", "ord": 0}, {"name": "Back", "ord": 1}],
            "tmpls": [{"name": "Card 1", "ord": 0, "qfmt": "{{Front}}",
                       "afmt": '{{FrontSide}}<hr id="answer">{{Back}}'}],
        },
        str(cloze_id): {
            "id": cloze_id, "name": "Cloze", "type": 1, "mod": 1700000000000, "usn": -1,
            "sortf": 0, "did": 1700000000002, "css": ".card{}",
            "flds": [{"name": "Text", "ord": 0}, {"name": "Extra", "ord": 1}],
            "tmpls": [{"name": "Cloze", "ord": 0, "qfmt": "{{cloze:Text}}",
                       "afmt": "{{cloze:Text}}"}],
        },
    }
    deck_energy, deck_resp = 1700000000001, 1700000000002
    decks = {
        "1": {"id": 1, "name": "Default", "usn": -1, "collapsed": False},
        str(deck_energy): {"id": deck_energy, "name": "Biology::Cell energy", "usn": -1},
        str(deck_resp): {"id": deck_resp, "name": "Biology::Cell energy::Respiration", "usn": -1},
    }
    db.execute(
        "INSERT INTO col VALUES (1, 1700000000000, 1700000000000, 1700000000000, 11, 0, -1, 0, '{}', ?, ?, '{}', '{}')",
        (json.dumps(models), json.dumps(decks)),
    )
    US = "\x1f"
    notes = [
        # id, guid, mid, flds
        (1700000001001, "guid-mito", basic_id, US.join([
            "Mitochondria",
            "Makes most of the cell&#39;s energy (ATP)."])),
        (1700000001002, "guid-glyco", basic_id, US.join([
            "Glycolysis", "Splits glucose into two pyruvate molecules."])),
        (1700000001003, "guid-empty", basic_id, US.join([
            "What is ATP synthase?", ""])),  # skipped: empty back
        (1700000001004, "guid-chloro", basic_id, US.join([
            "Chlorophyll", 'Green pigment in chloroplasts.<br><img src="leaf.jpg">'])),
        (1700000001005, "guid-krebs", cloze_id, US.join([
            "The {{c1::Krebs cycle}} produces {{c2::NADH::electron carrier}}.",
            "Anaerobic steps first."])),
        (1700000001006, "guid-osmosis", cloze_id, US.join([
            "Water moves by {{c1::osmosis}} across a membrane.", ""])),
        (1700000001007, "guid-orphan", basic_id, US.join([
            "Orphan term", "This note has no card in any deck."])),  # skipped: no card
    ]
    for nid, guid, mid, flds in notes:
        sfld = flds.split(US)[0]
        db.execute(
            "INSERT INTO notes VALUES (?, ?, ?, 1700000000000, -1, ?, ?, 0, 0, '')",
            (nid, guid, mid, flds, sfld),
        )
    cards = [
        # id, nid, did, ord
        (1700000002001, 1700000001001, deck_energy, 0),
        (1700000002002, 1700000001002, deck_energy, 0),
        (1700000002003, 1700000001003, deck_energy, 0),
        (1700000002004, 1700000001004, deck_energy, 0),
        (1700000002005, 1700000001005, deck_resp, 0),
        (1700000002006, 1700000001005, deck_resp, 1),
        (1700000002007, 1700000001006, deck_resp, 0),
    ]
    for cid, nid, did, ord_ in cards:
        db.execute(
            "INSERT INTO cards VALUES (?, ?, ?, ?, 1700000000000, -1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, '')",
            (cid, nid, did, ord_),
        )
    db.execute(
        "INSERT INTO revlog VALUES (1700000003001, 1700000002001, -1, 3, 10, 0, 2500, 12000, 1)"
    )
    db.commit()
    db_bytes = None
    # Serialize the in-memory DB to bytes via a temp file in memory: use
    # sqlite3 backup into a second connection over a file-like target.
    import tempfile, os
    fd, path = tempfile.mkstemp(suffix=".anki2")
    os.close(fd)
    try:
        dest = sqlite3.connect(path)
        db.backup(dest)
        dest.close()
        db_bytes = Path(path).read_bytes()
    finally:
        os.unlink(path)
    media = json.dumps({"0": "leaf.jpg"})
    jpeg = b"\xff\xd8\xff\xe0" + b"fake-jpeg-for-the-fixture" + b"\xff\xd9"
    return zip_bytes([
        ("collection.anki2", db_bytes),
        ("media", media),
        ("0", jpeg),
    ])


def make_anki_large():
    """Many notes (interior b-tree pages) plus one long field (overflow pages)."""
    db = sqlite3.connect(":memory:")
    db.executescript(
        """
        CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null,
          scm integer not null, ver integer not null, dty integer not null, usn integer not null,
          ls integer not null, conf text not null, models text not null, decks text not null,
          dconf text not null, tags text not null);
        CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null,
          mod integer not null, usn integer not null, flds text not null, sfld text not null,
          csum integer not null, flags integer not null, data text not null);
        CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null,
          ord integer not null, mod integer not null, usn integer not null, type integer not null,
          queue integer not null, due integer not null, ivl integer not null, factor integer not null,
          reps integer not null, lapses integer not null, left integer not null, odue integer not null,
          odid integer not null, flags integer not null, data text not null);
        """
    )
    basic_id, deck_id = 1600000000001, 1800000000001
    models = {str(basic_id): {"id": basic_id, "name": "Basic", "type": 0,
                              "flds": [{"name": "Front"}, {"name": "Back"}], "tmpls": []}}
    decks = {str(deck_id): {"id": deck_id, "name": "Big deck"}}
    db.execute(
        "INSERT INTO col VALUES (1, 0, 0, 0, 11, 0, -1, 0, '{}', ?, ?, '{}', '{}')",
        (json.dumps(models), json.dumps(decks)),
    )
    US = "\x1f"
    for i in range(300):
        nid = 1800000001000 + i
        db.execute(
            "INSERT INTO notes VALUES (?, ?, ?, 0, -1, ?, ?, 0, 0, '')",
            (nid, f"guid-{i}", basic_id, US.join([f"Term {i}", f"Meaning number {i}"]), f"Term {i}"),
        )
        db.execute(
            "INSERT INTO cards VALUES (?, ?, ?, 0, 0, -1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, '')",
            (1800000002000 + i, nid, deck_id),
        )
    long_back = "Long " + "x" * 5000
    db.execute(
        "INSERT INTO notes VALUES (?, ?, ?, 0, -1, ?, ?, 0, 0, '')",
        (1800000002000, "guid-long", basic_id, US.join(["Long back term", long_back]), "Long back term"),
    )
    db.execute(
        "INSERT INTO cards VALUES (?, ?, ?, 0, 0, -1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, '')",
        (1800000003000, 1800000002000, deck_id),
    )
    db.commit()
    import tempfile, os
    fd, path = tempfile.mkstemp(suffix=".anki2")
    os.close(fd)
    try:
        dest = sqlite3.connect(path)
        db.backup(dest)
        dest.close()
        db_bytes = Path(path).read_bytes()
    finally:
        os.unlink(path)
    return zip_bytes([("collection.anki2", db_bytes), ("media", "{}")])


def make_obsidian():
    return zip_bytes([
        ("Biology/Unit 1/Cells.md", "# Cells\n\nThe cell is the smallest unit of life.\n"),
        ("Biology/Genetics.md", "Genetics notes without a heading.\n\nDNA carries the instructions.\n"),
        ("Welcome.md", "# Welcome\n\nStart here.\n"),
        ("School/Geography 0123456789abcdef0123456789abcdef.md", "Rivers flow to the sea.\n"),
        ("Biology/Unit 1/diagram.png", b"\x89PNG\r\n\x1a\nfake-png"),
        ("Empty.md", ""),
    ])


def make_quizlet():
    return (
        "ATP\tEnergy currency of the cell\n"
        "NADH\tElectron carrier\n"
        "Glycolysis\tSplits glucose into pyruvate\n"
        "Incomplete line without a separator\n"
    )


(HERE / "anki-bio.apkg").write_bytes(make_anki())
(HERE / "anki-many.apkg").write_bytes(make_anki_large())
(HERE / "obsidian-vault.zip").write_bytes(make_obsidian())
(HERE / "quizlet-export.txt").write_text(make_quizlet(), encoding="utf-8")
print("wrote", HERE / "anki-bio.apkg", HERE / "obsidian-vault.zip", HERE / "quizlet-export.txt")
