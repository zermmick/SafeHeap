import copy
import sys
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor

SRC = "Clash of Commits_ Idea Submission Template.pptx"
OUT = "SafeHeap_ClashOfCommits.pptx"

prs = Presentation(SRC)


def _drop_para(p):
    p._p.getparent().remove(p._p)


def set_text(shape, text, size=None, bold=None):
    """Replace a shape's text, keeping the first run's colour/font where possible."""
    tf = shape.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    runs = list(p.runs)
    if runs:
        runs[0].text = text
        for r in runs[1:]:
            r._r.getparent().remove(r._r)
    else:
        p.add_run().text = text
    for extra in list(tf.paragraphs[1:]):
        _drop_para(extra)
    for r in p.runs:
        if size:
            r.font.size = Pt(size)
        if bold is not None:
            r.font.bold = bold


def set_lines(shape, lines, size=None, bold=None):
    tf = shape.text_frame
    tf.word_wrap = True
    paras = list(tf.paragraphs)
    # clone/remove paragraphs to match
    while len(tf.paragraphs) < len(lines):
        src = tf.paragraphs[-1]._p
        tf.paragraphs[-1]._p.addnext(copy.deepcopy(src))
    while len(tf.paragraphs) > len(lines):
        _drop_para(tf.paragraphs[-1])
    for p, line in zip(tf.paragraphs, lines):
        runs = list(p.runs)
        if runs:
            runs[0].text = line
            for r in runs[1:]:
                r._r.getparent().remove(r._r)
        else:
            p.add_run().text = line
        for r in p.runs:
            if size:
                r.font.size = Pt(size)
            if bold is not None:
                r.font.bold = bold


def by_name(slide, name):
    for sh in slide.shapes:
        if sh.name == name:
            return sh
    raise KeyError(name)


# ---------------------------------------------------------------- slide 1
s = prs.slides[0]
set_text(by_name(s, "Google Shape;66;p17"), "SAFEHEAP", 20, True)
set_text(by_name(s, "Google Shape;68;p17"),
         "Tossable sensor spheres find the wet pocket before aflatoxin does — offline, no SIM, no cloud bill.", 13)
set_text(by_name(s, "Google Shape;70;p17"), "TRACK  ·  AGRITECH / IOT + SOFTWARE", 9.5, True)
set_text(by_name(s, "Google Shape;73;p17"), "Team SafeHeap", 15, True)
set_lines(by_name(s, "Google Shape;74;p17"), [
    "[Name] — Hardware & firmware",
    "[Name] — Cloud & data pipeline",
    "[Name] — Yard UI & exporter portal",
    "[Name] — Pitch, economics & yard audits",
    "[Name] — Assembly, demo & press safety",
], 10)

# ---------------------------------------------------------------- slide 2
s = prs.slides[1]
set_text(by_name(s, "Google Shape;88;p18"),
         "Coconut farmers, FPOs and copra mills drying 5–10 t heaps over 5–7 days, 6–10 batches a year. One missed wet pocket can spoil the batch.", 11)
set_text(by_name(s, "Google Shape;94;p18"),
         "Hand-feel, a wall thermometer and a calendar. The heap is turned on a fixed schedule; moisture is checked by oven or experience after drying.", 11)
set_text(by_name(s, "Google Shape;100;p18"),
         "The heap interior is unmeasured. Air gaps fool humidity sensors, coconut oil fouls them, and visible mould appears only after aflatoxin has formed.", 11)
set_text(by_name(s, "Google Shape;106;p18"),
         "Copra must reach 6–7% wb; above 12% wb at 28–35 °C, Aspergillus flavus can produce aflatoxin B1 (aw > 0.82). EU limits 2–8 ppb B1; US FDA 20 ppb total. MSP ₹12,027/qtl (2026).", 10.5)

# ---------------------------------------------------------------- slide 3
s = prs.slides[2]
set_text(by_name(s, "Google Shape;117;p19"), "SAFEHEAP — the heap's black box", 19, False)
set_text(by_name(s, "Google Shape;118;p19"),
         "A ₹1,200-class sensor sphere plus an offline gateway: measures moisture inside the heap, warns with a traffic light, and logs a verifiable drying record.", 12)
set_text(by_name(s, "Google Shape;124;p19"),
         "Toss 28–30 spheres into the heap. Read the G/Y/R yard board. Rake the red zone. Pull the tether out; sync and download the batch record.", 10.5)
set_text(by_name(s, "Google Shape;130;p19"),
         "Measures the buried pocket, not the shed air. Warns before visible mould. Works with no SIM and no internet.", 10.5)
set_text(by_name(s, "Google Shape;136;p19"),
         "Dual sensing: SHT4x air plus 4 through-shell dielectric pads that reject air gaps. One sphere runs copra or coco-peat firmware.", 10.5)

# ---------------------------------------------------------------- slide 4
s = prs.slides[3]
arch = ["Sensor sphere", "ESP-NOW LR mesh", "Edge gateway", "Firebase Spark", "React portal"]
for name, label in zip([
    "Google Shape;149;p20", "Google Shape;153;p20", "Google Shape;157;p20",
    "Google Shape;161;p20", "Google Shape;165;p20"], arch):
    set_text(by_name(s, name), label, 11.5, True)
cap = by_name(s, "Google Shape;166;p20")
cap.width = Inches(7.8)
set_text(cap, "Offline: gateway → yard board + SD log.  Online: gateway → Firebase → PDF.", 9.5)
set_text(by_name(s, "Google Shape;173;p20"),
         "Run the physics on the ESP32. The heap stays safe when Wi-Fi, cloud and SIM are down; the cloud only holds records.", 10.5)
set_text(by_name(s, "Google Shape;179;p20"),
         "Air-gap rejection: four pads, median-of-contacts plus SHT4x cross-check, so one dry face cannot mask a wet pocket.", 10.5)
set_text(by_name(s, "Google Shape;185;p20"),
         "Replay harness: same JSON through gateway → API → UI. Bench test: dry vs wet bucket flips status; duplicate packets are idempotent.", 10.5)

# ---------------------------------------------------------------- slide 5
s = prs.slides[4]
set_text(by_name(s, "Google Shape;200;p21"),
         "In: copra and coco-peat curing mounds, 30-sphere kit, offline alerts, batch record, portal.\nOut: cellular, IVR, cloud AI, press control, open floors.", 9.5)
set_text(by_name(s, "Google Shape;206;p21"),
         "₹0 SIM. ₹0 cloud on Firebase Spark: 96 batched writes/day vs 20k/day free. ~₹200–350/month power. Professional host: $0–5/month pilot; ~$25/month at 100 yards.", 9.5)
set_text(by_name(s, "Google Shape;212;p21"),
         "No yard Wi-Fi → hotspot sync. Quota → SD buffer. Drift → 2-point recalibration. Certificate trust → HMAC + timestamp anchor.", 9.5)
set_text(by_name(s, "Google Shape;218;p21"),
         "Pilot 3 yards with an FPO; labelled moisture dataset; WPC ETA; DFM and BOM quotes; rental at ₹500–1,000/batch.", 9.5)

# ---------------------------------------------------------------- slide 6
s = prs.slides[5]
set_text(by_name(s, "Google Shape;232;p22"), "2%", 40)
set_text(by_name(s, "Google Shape;233;p22"),
         "spoilage prevented per batch pays back the kit in under 3 batches", 11, True)
set_text(by_name(s, "Google Shape;236;p22"),
         "60 qtl × ₹120/kg = ₹7.2 lakh batch. 2% = 120 kg = ₹14,400. Six batches/year = ₹86,400. CapEx ₹39.5k → 2.7 batches.", 10)
set_text(by_name(s, "Google Shape;242;p22"),
         "From “turn the heap on day 4” to “turn Zone C today”. From a rejected container to a documented batch.", 10.5)
set_text(by_name(s, "Google Shape;248;p22"),
         "Coir exporters (RHP), oil mills, FPOs, warehouse operators and agri-lenders financing stored produce.", 10.5)
set_text(by_name(s, "Google Shape;254;p22"),
         "A false RED causes unnecessary raking; a certificate is read as a laboratory aflatoxin test.", 10.5)
set_text(by_name(s, "Google Shape;260;p22"),
         "Require 2-of-4 pads plus sustained RH; show confidence. Label the PDF a process record — sampling and lab test still required.", 10.5)

# ---------------------------------------------------------------- slide 7
s = prs.slides[6]
for sh in s.shapes:
    if sh.has_table:
        table = sh.table
        # the template's column grid is 9.3in wide; its frame ext is wrong
        sh.width = Inches(9.3)
        rows = [
            ["TYPE", "SOURCE", "WHAT IT GAVE US", "BORROWED / OURS", "LICENCE"],
            ["Paper", "Diamante, Moisture adsorption isotherms of copra, 1995",
             "Copra isotherm; critical moisture for mould and aflatoxin", "Borrowed theory", "Published paper"],
            ["Paper", "Peden et al., 2.4 GHz water content of leaves, 2021",
             "2.4 GHz loss vs water path, 30 dB at ≤14 mm", "Borrowed RF budget", "CC BY"],
            ["Standard", "FAO HACCP mycotoxin manual 2003; PH BAFS copra bulletin 2021",
             "aw >0.82; dry to ≤12% wb; store at 6–7%", "Borrowed", "Public"],
            ["Regulation", "EU 2023/915 Annex I; US FDA CPG 555.400",
             "Aflatoxin B1 2–8 ppb; total 20 ppb", "Borrowed", "Public"],
            ["Patent", "TeleSense US12013257B2; Centaur US10296863B2",
             "Round sensor-pod prior art; design-around", "Borrowed prior art", "Public patent text"],
        ]
        for r, row in enumerate(rows):
            for c, val in enumerate(row):
                cell = table.cell(r, c)
                set_text(cell, val, 7.5, True if r == 0 or c == 0 else False)
                cell.margin_left = Inches(0.05)
                cell.margin_right = Inches(0.05)
                cell.margin_top = Inches(0.02)
                cell.margin_bottom = Inches(0.02)
        for r in range(len(table.rows)):
            table.rows[r].height = Inches(0.46)

# add full source line below the table
box = s.shapes.add_textbox(Inches(0.35), Inches(4.52), Inches(6.9), Inches(0.55))
tf = box.text_frame
tf.word_wrap = True
p = tf.paragraphs[0]
r = p.add_run()
r.text = ("Also: PIB MSP 2026 · WPC GSR 853(E) · Espressif ESP-NOW docs · Firebase pricing · "
          "TI LiFePO4 design note · FAO 2003 · PH BAFS 2021")
r.font.size = Pt(7.5)
r.font.name = "Arial"
r.font.color.rgb = RGBColor(0x59, 0x59, 0x59)

# ---------------------------------------------------------------- slide 8
s = prs.slides[7]
set_text(by_name(s, "Google Shape;280;p24"), "SOFTWARE BUILD & DEMO")
set_text(by_name(s, "Google Shape;286;p24"),
         "24 h build: idempotent ingest API → Firestore batch model → G/Y/R yard board → React portal with in-browser PDF. "
         "Demo replays a real batch JSON, so the software works without hardware. Add repo link and API contract here.", 11.5)

prs.save(OUT)
print("saved", OUT)
