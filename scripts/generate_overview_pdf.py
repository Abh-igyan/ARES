import os
import sys
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image, PageBreak
)
from reportlab.pdfgen import canvas

class NumberedCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self.draw_header_footer(num_pages)
            super().showPage()
        super().save()

    def draw_header_footer(self, total_pages):
        self.saveState()
        self.setFont("Helvetica-Bold", 8)
        self.setFillColor(colors.HexColor("#64748b"))

        # Running Header (pages > 1)
        if self._pageNumber > 1:
            self.drawString(36, 812, "ARES // Autonomous Rugged Edge Sentinel — Comprehensive System Brief & PPT Blueprint")
            self.drawRightString(A4[0] - 36, 812, "COMPETITION & EXECUTIVE BRIEF")
            self.setStrokeColor(colors.HexColor("#cbd5e1"))
            self.setLineWidth(0.5)
            self.line(36, 806, A4[0] - 36, 806)

        # Running Footer (all pages)
        self.setStrokeColor(colors.HexColor("#cbd5e1"))
        self.setLineWidth(0.5)
        self.line(36, 34, A4[0] - 36, 34)
        
        self.setFont("Helvetica", 8)
        self.setFillColor(colors.HexColor("#64748b"))
        self.drawString(36, 22, "Deterministic Modular Orchestration for Cyber-Physical Systems | Target Asset: MOTOR-01 (ESP32 HIL Ready)")
        page_str = f"Page {self._pageNumber} of {total_pages}"
        self.drawRightString(A4[0] - 36, 22, page_str)
        self.restoreState()

def create_ares_pdf(output_pdf_path, screenshot_path):
    doc = SimpleDocTemplate(
        output_pdf_path,
        pagesize=A4,
        leftMargin=36,
        rightMargin=36,
        topMargin=44,
        bottomMargin=44
    )

    styles = getSampleStyleSheet()

    # Brand Colors
    c_primary = colors.HexColor("#0f172a")     # Slate 900
    c_blue = colors.HexColor("#0284c7")        # Sky 600
    c_cyan = colors.HexColor("#0891b2")        # Cyan 600
    c_dark = colors.HexColor("#1e293b")        # Slate 800
    c_text = colors.HexColor("#334155")        # Slate 700
    c_muted = colors.HexColor("#64748b")       # Slate 500

    title_style = ParagraphStyle(
        'DocTitle',
        parent=styles['Normal'],
        fontName='Helvetica-Bold',
        fontSize=21,
        leading=25,
        textColor=c_primary,
        spaceAfter=2
    )

    subtitle_style = ParagraphStyle(
        'DocSubtitle',
        parent=styles['Normal'],
        fontName='Helvetica-Bold',
        fontSize=10.5,
        leading=14,
        textColor=c_cyan,
        spaceAfter=8
    )

    h1_style = ParagraphStyle(
        'Heading1_Custom',
        parent=styles['Normal'],
        fontName='Helvetica-Bold',
        fontSize=12.5,
        leading=16,
        textColor=c_primary,
        spaceBefore=8,
        spaceAfter=4,
        keepWithNext=True
    )

    h2_style = ParagraphStyle(
        'Heading2_Custom',
        parent=styles['Normal'],
        fontName='Helvetica-Bold',
        fontSize=9.5,
        leading=13,
        textColor=c_blue,
        spaceBefore=6,
        spaceAfter=3,
        keepWithNext=True
    )

    body_style = ParagraphStyle(
        'Body_Custom',
        parent=styles['Normal'],
        fontName='Helvetica',
        fontSize=8.5,
        leading=11.8,
        textColor=c_text,
        spaceAfter=5
    )

    bullet_style = ParagraphStyle(
        'Bullet_Custom',
        parent=styles['Normal'],
        fontName='Helvetica',
        fontSize=8,
        leading=11.2,
        textColor=c_text,
        leftIndent=10,
        spaceAfter=2.5
    )

    code_style = ParagraphStyle(
        'Code_Custom',
        parent=styles['Normal'],
        fontName='Courier',
        fontSize=7.5,
        leading=9.5,
        textColor=c_dark
    )

    callout_style = ParagraphStyle(
        'Callout_Text',
        parent=styles['Normal'],
        fontName='Helvetica',
        fontSize=8,
        leading=11.2,
        textColor=c_dark
    )

    table_cell_style = ParagraphStyle(
        'TableCell',
        parent=styles['Normal'],
        fontName='Helvetica',
        fontSize=7.5,
        leading=10,
        textColor=c_text
    )

    table_header_style = ParagraphStyle(
        'TableHeader',
        parent=styles['Normal'],
        fontName='Helvetica-Bold',
        fontSize=7.8,
        leading=10,
        textColor=colors.white
    )

    story = []

    # =========================================================================
    # PAGE 1: TITLE, METADATA, EXECUTIVE SUMMARY, ARCHITECTURE & DECOUPLING
    # =========================================================================
    story.append(Paragraph("ARES // Autonomous Rugged Edge Sentinel", title_style))
    story.append(Paragraph("Deterministic Modular Orchestration for Cyber-Physical Decision Systems", subtitle_style))
    
    meta_data = [
        [
            Paragraph("<b>Version:</b> 1.0 (Refactored Baseline)", table_cell_style),
            Paragraph("<b>Operating Mode:</b> SIMULATION", table_cell_style),
            Paragraph("<b>Target Asset:</b> MOTOR-01 (ESP32 Ready)", table_cell_style),
            Paragraph("<b>Purpose:</b> Comprehensive Deck Blueprint", table_cell_style),
        ]
    ]
    t_meta = Table(meta_data, colWidths=[130, 110, 150, 130])
    t_meta.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#f1f5f9")),
        ('BOX', (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('TOPPADDING', (0, 0), (-1, -1), 3),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
        ('LEFTPADDING', (0, 0), (-1, -1), 6),
        ('RIGHTPADDING', (0, 0), (-1, -1), 6),
    ]))
    story.append(t_meta)
    story.append(Spacer(1, 8))

    story.append(Paragraph("1. Executive Summary & Core Mission", h1_style))
    story.append(Paragraph(
        "<b>ARES (Autonomous Rugged Edge Sentinel)</b> is a deterministic, rule-based cyber-physical decision engine "
        "designed to safeguard critical industrial rotating machinery (pumps, compressors, CNC spindles, turbomachinery). "
        "It acts as a <b>cyber-physical firewall and intelligent governor</b> positioned between untrusted supervisory "
        "networks (IT/SCADA/Cloud) and physical edge actuators.",
        body_style
    ))

    exec_callout = [
        [
            Paragraph(
                "<b>The Industrial Challenge & Value Proposition:</b><br/>"
                "• <b>IT/OT Convergence Risk:</b> Attackers can inject unauthorized setpoints (Stuxnet-style tampering) or spoof sensors over compromised networks.<br/>"
                "• <b>Traditional PLC Limitations:</b> Conventional PLCs rely on rigid binary trips that trigger abrupt production halts or miss slow physical degradation.<br/>"
                "• <b>The AI Safety Dilemma:</b> LLMs and black-box generative AI models hallucinate and cannot be permitted to actuate high-voltage physical hardware without deterministic safety guarantees.<br/>"
                "• <b>The ARES Solution:</b> A 100% deterministic, policy-gated 6-stage pipeline integrating mathematical physics models, a forward-predictive Digital Twin, and an isolated execution governor with zero blind actuation.",
                callout_style
            )
        ]
    ]
    t_callout = Table(exec_callout, colWidths=[520])
    t_callout.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
        ('BOX', (0, 0), (-1, -1), 1, colors.HexColor("#0284c7")),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
        ('TOPPADDING', (0, 0), (-1, -1), 6),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
    ]))
    story.append(t_callout)
    story.append(Spacer(1, 8))

    story.append(Paragraph("2. System Architecture & Hardware Decoupling", h1_style))
    story.append(Paragraph(
        "A critical achievement of the refactor is the complete architectural decoupling between the ARES decision engine "
        "and the physical/simulated asset via an explicit Hardware Abstraction Layer (HAL):",
        body_style
    ))

    arch_rows = [
        [Paragraph("Component", table_header_style), Paragraph("Role & Responsibilities in ARES", table_header_style), Paragraph("Implementation Location", table_header_style)],
        [
            Paragraph("<b>AssetAdapter Interface</b>", table_cell_style),
            Paragraph("Strict contract defining telemetry reading, RPM actuation, safe-mode clamping, and connection health.", table_cell_style),
            Paragraph("<code>src/engine/assetAdapter.ts</code>", code_style)
        ],
        [
            Paragraph("<b>SimulatedAssetAdapter</b>", table_cell_style),
            Paragraph("Wraps high-fidelity mathematical motor simulation (thermal inertia, vibration spectrum, torque, wear).", table_cell_style),
            Paragraph("<code>src/engine/simulatedAssetAdapter.ts</code>", code_style)
        ],
        [
            Paragraph("<b>ESP32AssetAdapter (Stub)</b>", table_cell_style),
            Paragraph("Hardware-in-the-loop adapter ready to route JSON commands and telemetry over serial/HTTP/MQTT to physical ESP32.", table_cell_style),
            Paragraph("<code>src/engine/esp32AssetAdapter.stub.ts</code>", code_style)
        ],
        [
            Paragraph("<b>Deterministic Engine Core</b>", table_cell_style),
            Paragraph("Coordinates ingestion, anomaly detection, digital-twin validation, policy evaluation, and recovery verification.", table_cell_style),
            Paragraph("<code>src/engine/engine.ts</code>", code_style)
        ],
        [
            Paragraph("<b>Policy & Execution Kernel</b>", table_cell_style),
            Paragraph("Enforces execution allowlists, parameter bounding, rate limiting, and cryptographic execution grants.", table_cell_style),
            Paragraph("<code>src/engine/policy.ts</code><br/><code>src/engine/executor.ts</code>", code_style)
        ]
    ]
    t_arch = Table(arch_rows, colWidths=[120, 260, 140])
    t_arch.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_dark),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_arch)

    # =========================================================================
    # PAGE 2: 6-STAGE AUTONOMOUS PIPELINE & CYBER-PHYSICAL SECURITY
    # =========================================================================
    story.append(PageBreak())
    story.append(Paragraph("3. The 6-Stage Autonomous Decision Loop", h1_style))
    story.append(Paragraph(
        "ARES replaces black-box automation with an auditable six-stage pipeline that executes synchronously "
        "every tick (100ms) or upon trigger events. No recommendation can actuate hardware without policy authorization:",
        body_style
    ))

    pipeline_stages = [
        [Paragraph("Pipeline Stage", table_header_style), Paragraph("Function & Operations", table_header_style), Paragraph("Fail-Safe & Governance Rule", table_header_style)],
        [
            Paragraph("<b>1. SENSE</b>", table_cell_style),
            Paragraph("Ingests telemetry (RPM, vibration, temperature, current) and incoming network commands. Validates JSON schemas and data freshness.", table_cell_style),
            Paragraph("Rejects malformed JSON, NaN readings, and stale packets without interrupting execution.", table_cell_style)
        ],
        [
            Paragraph("<b>2. DIAGNOSE</b>", table_cell_style),
            Paragraph("Deterministic classifier identifies root causes: Mechanical Wear, Sensor Spoofing, Command Tampering, or Thermal Creep.", table_cell_style),
            Paragraph("Never directly actuates motor. Only generates candidate mitigating actions.", table_cell_style)
        ],
        [
            Paragraph("<b>3. VALIDATE<br/>(Digital Twin)</b>", table_cell_style),
            Paragraph("Simulates candidate actions forward 30 seconds into the future using physical state differential equations.", table_cell_style),
            Paragraph("Marks action <code>UNSAFE</code> if forecasted trajectory exceeds thermal (85°C) or vibration (0.5 mm/s) limits.", table_cell_style)
        ],
        [
            Paragraph("<b>4. APPROVE<br/>(Policy Engine)</b>", table_cell_style),
            Paragraph("Evaluates action against strict safety policies: allowlist, rate-limiting, and operator authorization requirements.", table_cell_style),
            Paragraph("Requires explicit human-in-the-loop approval if speed reduction > 30% or under sensor conflict.", table_cell_style)
        ],
        [
            Paragraph("<b>5. EXECUTE</b>", table_cell_style),
            Paragraph("Transforms policy-authorized grant into actuator command dispatched to <code>AssetAdapter</code>.", table_cell_style),
            Paragraph("Only single-use, non-expired cryptographic grants can actuate the motor.", table_cell_style)
        ],
        [
            Paragraph("<b>6. VERIFY</b>", table_cell_style),
            Paragraph("Distinguishes <b>Command Acknowledged</b> from <b>Physical Response Observed</b> over a rolling recovery window.", table_cell_style),
            Paragraph("If motor fails to respond physically within deadline, engine trips to <code>SAFE_MODE</code>.", table_cell_style)
        ]
    ]
    t_pipe = Table(pipeline_stages, colWidths=[85, 255, 180])
    t_pipe.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_primary),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_pipe)
    story.append(Spacer(1, 8))

    story.append(Paragraph("4. Cyber-Physical Security & Trust Architecture", h1_style))
    story.append(Paragraph(
        "ARES is engineered specifically to prevent cyber attacks from causing physical equipment destruction. "
        "It achieves this via three tightly coupled defense mechanisms:",
        body_style
    ))

    cyber_rows = [
        [Paragraph("Security Domain", table_header_style), Paragraph("Threat Vector Mitigated", table_header_style), Paragraph("ARES Defensive Mechanism", table_header_style)],
        [
            Paragraph("<b>Command Channel Integrity</b>", table_cell_style),
            Paragraph("Man-In-The-Middle (MITM) setpoint tampering, rogue gateway injection, unauthorized speed surges.", table_cell_style),
            Paragraph("Validates source identity and HMAC signatures. Quarantines unverified packets; clamps unsafe values before reaching actuator.", table_cell_style)
        ],
        [
            Paragraph("<b>Cross-Sensor Physics Validation</b>", table_cell_style),
            Paragraph("Sensor spoofing attacks (e.g., transmitting fake nominal vibration while bearing degrades).", table_cell_style),
            Paragraph("Coupled thermodynamic equations cross-reference RPM, Current, and Temp. Flags <code>SENSOR_ANOMALY</code> and disables spoofed signal.", table_cell_style)
        ],
        [
            Paragraph("<b>Fail-Safe Remote Isolation</b>", table_cell_style),
            Paragraph("Loss of network integrity, malicious remote control, or unverified recovery.", table_cell_style),
            Paragraph("Severing remote control channels, reverting asset to local HMI manual mode, and dropping setpoint to minimum idle (500 RPM).", table_cell_style)
        ]
    ]
    t_cyber = Table(cyber_rows, colWidths=[120, 180, 220])
    t_cyber.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_dark),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_cyber)

    # =========================================================================
    # PAGE 3: LIVE DASHBOARD COCKPIT & UI SPECIFICATION
    # =========================================================================
    story.append(PageBreak())
    story.append(Paragraph("5. Live Dashboard Cockpit & User Interface", h1_style))
    story.append(Paragraph(
        "The ARES user interface was completely reorganized around the physical decision loop, eliminating visual clutter "
        "and focusing on live operational clarity for competition judges and plant operators:",
        body_style
    ))

    if os.path.exists(screenshot_path):
        img = Image(screenshot_path, width=520, height=292.5)
        story.append(img)
        story.append(Spacer(1, 3))
        story.append(Paragraph("<i>Figure 1: Refactored ARES Cockpit running live in SIMULATION mode at 1000 RPM nominal operation.</i>", ParagraphStyle('Caption', parent=styles['Normal'], fontName='Helvetica-Oblique', fontSize=7.5, textColor=c_muted, alignment=1)))
        story.append(Spacer(1, 6))

    ui_panel_rows = [
        [Paragraph("Cockpit Zone", table_header_style), Paragraph("Component", table_header_style), Paragraph("Display & Interactive Capabilities", table_header_style)],
        [
            Paragraph("<b>Header Bar</b>", table_cell_style),
            Paragraph("Branding & Edge Status", table_cell_style),
            Paragraph("Engine connection state (ONLINE), Asset ID (MOTOR-01), Operating Mode badge (SIMULATION vs HARDWARE-IN-THE-LOOP).", table_cell_style)
        ],
        [
            Paragraph("<b>Demo Controls</b>", table_cell_style),
            Paragraph("Scenario & Command Bar", table_cell_style),
            Paragraph("Instant execution of Scenarios A/B/C, manual setpoint dispatch, packet injection, and asset reset.", table_cell_style)
        ],
        [
            Paragraph("<b>Asset Cards</b>", table_cell_style),
            Paragraph("Live KPI Metric Strip", table_cell_style),
            Paragraph("State (NORMAL/WARNING/SAFE), Actual vs Target RPM, Vibration (with trust indicator), Temp, and Edge Connection.", table_cell_style)
        ],
        [
            Paragraph("<b>Control Loop Strip</b>", table_cell_style),
            Paragraph("Pipeline Progress Stepper", table_cell_style),
            Paragraph("Visual chevrons updating live across Sense → Diagnose → Validate → Approve → Execute → Verify.", table_cell_style)
        ],
        [
            Paragraph("<b>Telemetry Charts</b>", table_cell_style),
            Paragraph("Twin Forecasting Visualizer", table_cell_style),
            Paragraph("Twin-overlay charts rendering rolling 60s past observed data vs 30s forward digital twin predictions with safety limit lines.", table_cell_style)
        ],
        [
            Paragraph("<b>Decision Panel</b>", table_cell_style),
            Paragraph("Active Incident Focus", table_cell_style),
            Paragraph("Displays incident diagnosis, twin verdict, policy decision, read-only AI natural-language explanation, and operator Approve/Reject controls.", table_cell_style)
        ]
    ]
    t_ui = Table(ui_panel_rows, colWidths=[85, 125, 310])
    t_ui.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_dark),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 3.5),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3.5),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_ui)

    # =========================================================================
    # PAGE 4: DEMO SCENARIOS & PPT BLUEPRINT (PART 1: SLIDES 1-5)
    # =========================================================================
    story.append(PageBreak())
    story.append(Paragraph("6. Built-In Demonstration Scenarios & Validation", h1_style))
    story.append(Paragraph(
        "ARES ships with pre-configured deterministic scenarios designed to highlight specific failure and attack modes:",
        body_style
    ))

    scen_rows = [
        [Paragraph("Scenario", table_header_style), Paragraph("Trigger / Event", table_header_style), Paragraph("ARES Pipeline Reaction", table_header_style), Paragraph("Final Safe State", table_header_style)],
        [
            Paragraph("<b>Scenario A:<br/>Normal Setpoint</b>", table_cell_style),
            Paragraph("Operator raises speed 1000 → 1100 RPM.", table_cell_style),
            Paragraph("Twin predicts thermal stability; Policy grants <code>ALLOW</code>. Dispatched without incident.", table_cell_style),
            Paragraph("Motor runs at 1100 RPM. State: <code>NORMAL</code>.", table_cell_style)
        ],
        [
            Paragraph("<b>Scenario B:<br/>Bearing Wear</b>", table_cell_style),
            Paragraph("Bearing wear injected at t=1s. Vibration rises above 0.5 mm/s.", table_cell_style),
            Paragraph("Detection triggers <code>MECHANICAL_ANOMALY</code>. Twin validates speed reduction (1000 → 700 RPM). Policy automatically authorizes.", table_cell_style),
            Paragraph("Vibration drops below threshold. State: <code>STABILIZED</code>.", table_cell_style)
        ],
        [
            Paragraph("<b>Scenario C:<br/>Command Tampering</b>", table_cell_style),
            Paragraph("MITM rewrites 1200 RPM to 3000 RPM from rogue gateway.", table_cell_style),
            Paragraph("Provenance check fails; quarantined. Twin predicts thermal catastrophic trip. Policy requires approval. Action rejected.", table_cell_style),
            Paragraph("Malicious command blocked. Motor stays at safe speed.", table_cell_style)
        ],
        [
            Paragraph("<b>Advanced:<br/>Sensor Spoofing</b>", table_cell_style),
            Paragraph("Vibration sensor artificially clamped to nominal while bearing wears.", table_cell_style),
            Paragraph("Cross-sensor correlation detects thermodynamic mismatch. Sensor flagged <code>UNTRUSTED</code>. Verification cannot confirm recovery.", table_cell_style),
            Paragraph("Deterministic trip to <code>SAFE_MODE</code> (500 RPM).", table_cell_style)
        ]
    ]
    t_scen = Table(scen_rows, colWidths=[85, 125, 190, 120])
    t_scen.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_primary),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_scen)
    story.append(Spacer(1, 10))

    story.append(Paragraph("7. Presentation Blueprint — Part 1: Strategic & Technical Core (Slides 1–5)", h1_style))
    story.append(Paragraph(
        "Use this structured outline to construct the first five slides of your high-impact pitch deck:",
        body_style
    ))

    deck_p1 = [
        [Paragraph("Slide # & Title", table_header_style), Paragraph("Core Purpose & Visual Layout", table_header_style), Paragraph("Talking Points & Key Bullets", table_header_style)],
        [
            Paragraph("<b>Slide 1<br/>Title & Mission</b>", table_cell_style),
            Paragraph("ARES Branding, Subtitle, Asset ID.<br/><i>Visual: High-tech dark mode cyber-physical asset rendering.</i>", table_cell_style),
            Paragraph("• ARES: Autonomous Rugged Edge Sentinel.<br/>• Deterministic modular orchestration for cyber-physical decision systems.<br/>• Protecting physical machinery from cyber threats and mechanical faults.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 2<br/>The Problem</b>", table_cell_style),
            Paragraph("The IT/OT Convergence Vulnerability.<br/><i>Visual: Split-screen: Cyber attack packet vs physical melted motor.</i>", table_cell_style),
            Paragraph("• Connected industrial machinery is vulnerable to rogue setpoint tampering.<br/>• PLCs only support rigid binary trips; SCADA lacks physical context.<br/>• AI agents hallucinate and cannot be trusted with direct hardware control.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 3<br/>The ARES Solution</b>", table_cell_style),
            Paragraph("Cyber-Physical Firewall Architecture.<br/><i>Visual: Clean 3-tier block diagram: Network → ARES Engine → Asset Adapter → Motor.</i>", table_cell_style),
            Paragraph("• Placed as a protective intelligent governor between IT and physical machinery.<br/>• Decoupled HAL architecture: software logic separated from physical hardware.<br/>• Zero unverified actuation: every action is policy-gated.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 4<br/>The 6-Stage Loop</b>", table_cell_style),
            Paragraph("The Sense → Verify Pipeline.<br/><i>Visual: 6-chevron horizontal stepper diagram matching the UI.</i>", table_cell_style),
            Paragraph("• Sense (quality filter) → Diagnose (root cause classification).<br/>• Validate (Digital Twin forward forecasting) → Approve (Policy & Human gate).<br/>• Execute (cryptographic grant) → Verify (closed-loop physical recovery check).", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 5<br/>Digital Twin Core</b>", table_cell_style),
            Paragraph("Physics-Informed Safety Forecasting.<br/><i>Visual: Telemetry chart comparing actual data vs 30s forward twin prediction.</i>", table_cell_style),
            Paragraph("• Solves thermodynamic differential equations in real-time.<br/>• Simulates proposed candidate actions in software before physical dispatch.<br/>• Automatically rejects setpoints that would cause cumulative thermal damage.", table_cell_style)
        ]
    ]
    t_deck_p1 = Table(deck_p1, colWidths=[80, 170, 270])
    t_deck_p1.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_dark),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_deck_p1)

    # =========================================================================
    # PAGE 5: PPT BLUEPRINT (PART 2: SLIDES 6-10) & HARDWARE/MULTI-AGENT ROADMAP
    # =========================================================================
    story.append(PageBreak())
    story.append(Paragraph("7. Presentation Blueprint — Part 2: Operations & Roadmap (Slides 6–10)", h1_style))
    story.append(Paragraph(
        "Use this structured outline to conclude your presentation with empirical proof, live demo, and vision:",
        body_style
    ))

    deck_p2 = [
        [Paragraph("Slide # & Title", table_header_style), Paragraph("Core Purpose & Visual Layout", table_header_style), Paragraph("Talking Points & Key Bullets", table_header_style)],
        [
            Paragraph("<b>Slide 6<br/>Cyber Trust</b>", table_cell_style),
            Paragraph("Provenance & Anti-Spoofing.<br/><i>Visual: Quarantined packet callout + sensor conflict alert badge.</i>", table_cell_style),
            Paragraph("• Detects and quarantines MITM command tampering.<br/>• Cross-sensor correlation exposes fake sensor readings.<br/>• Instant fallback to local manual mode upon security breach.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 7<br/>Live Cockpit UI</b>", table_cell_style),
            Paragraph("Operations Control Room.<br/><i>Visual: Full annotated screenshot of the ARES web interface.</i>", table_cell_style),
            Paragraph("• Dark-mode cockpit optimized for competition judging and industrial operators.<br/>• Live KPI cards, dual twin forecasting charts, and Active Decision Panel.<br/>• Human-in-the-loop approval workflow for high-risk interventions.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 8<br/>Live Demo Scenarios</b>", table_cell_style),
            Paragraph("Empirical Demonstration.<br/><i>Visual: Timeline showing Scenario B (Bearing Wear) & C (MITM).</i>", table_cell_style),
            Paragraph("• Scenario B: Autonomous mitigation of severe bearing degradation.<br/>• Scenario C: Interception and quarantine of malicious 3000 RPM surge.<br/>• Verification timeline proving physical recovery vs mere command acknowledgment.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 9<br/>Hardware Roadmap</b>", table_cell_style),
            Paragraph("Path to Physical ESP32 HIL.<br/><i>Visual: Circuit diagram: ESP32 + BLDC Motor + Tachometer + MPU-6050.</i>", table_cell_style),
            Paragraph("• Clean AssetAdapter abstraction enables zero-code engine rewrite.<br/>• Ready for direct ESP32 integration via secure HTTP/MQTT over WiFi/Serial.<br/>• Modular design allows swapping specialized AI sub-agents into safety kernel.", table_cell_style)
        ],
        [
            Paragraph("<b>Slide 10<br/>Summary & Impact</b>", table_cell_style),
            Paragraph("Conclusion & Value Proposition.<br/><i>Visual: Key KPI metric blocks: 100% Policy Gated, Zero Downtime.</i>", table_cell_style),
            Paragraph("• Eliminates catastrophic machinery damage while neutralizing cyber attacks.<br/>• Merges cutting-edge AI reasoning with deterministic safety engineering.<br/>• Presentation-ready software baseline poised for real-world deployment.", table_cell_style)
        ]
    ]
    t_deck_p2 = Table(deck_p2, colWidths=[80, 170, 270])
    t_deck_p2.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), c_dark),
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ('TOPPADDING', (0, 0), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 5),
        ('RIGHTPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_deck_p2)
    story.append(Spacer(1, 8))

    story.append(Paragraph("8. Hardware-in-the-Loop (HIL) & Multi-Agent Roadmap", h1_style))
    story.append(Paragraph(
        "ARES is explicitly designed to transition from this software prototype into real-world industrial hardware "
        "and future multi-agent architectures without restructuring the core codebase:",
        body_style
    ))

    story.append(Paragraph("• <b>Phase 1 (Current Baseline):</b> Deterministic modular software engine executing against a simulated industrial motor (<code>SimulatedAssetAdapter</code>). The UI cockpit provides interactive scenario execution and real-time observability.", bullet_style))
    story.append(Paragraph("• <b>Phase 2 (ESP32 Hardware-in-the-Loop):</b> Implement the <code>ESP32AssetAdapter</code> connecting to an ESP32 microcontroller governing a 12V/24V brushless DC motor. Sensor inputs will read from an optical encoder/tachometer and an MPU-6050 accelerometer over I2C, while commands are dispatched via secure HTTP/MQTT.", bullet_style))
    story.append(Paragraph("• <b>Phase 3 (Multi-Agent Wrapping):</b> Individual modules (Diagnosis, Digital Twin, Policy Reasoning) can be wrapped with specialized local LLM sub-agents. Crucially, the <b>actuation and policy gating kernel will remain strictly deterministic</b>, ensuring AI agents cannot bypass hard safety constraints.", bullet_style))
    story.append(Spacer(1, 8))

    summary_box = [
        [
            Paragraph(
                "<b>Document Summary & Presentation Readiness:</b><br/>"
                "This document summarizes the complete architectural, algorithmic, and user-experience design of ARES. "
                "All components, test suites, and UI layouts are synchronized and compiling with zero errors. "
                "Use the blueprints in Section 7 to construct your presentation slides with complete technical fidelity.",
                callout_style
            )
        ]
    ]
    t_sum = Table(summary_box, colWidths=[520])
    t_sum.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#f1f5f9")),
        ('BOX', (0, 0), (-1, -1), 1, colors.HexColor("#475569")),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
        ('TOPPADDING', (0, 0), (-1, -1), 5),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(t_sum)

    # Build PDF with custom canvas
    doc.build(story, canvasmaker=NumberedCanvas)
    print(f"Successfully generated PDF: {output_pdf_path}")

if __name__ == '__main__':
    output_pdf = os.path.abspath("ARES_System_Overview_and_Presentation_Guide.pdf")
    screenshot = r"C:\Users\sruja\.gemini\antigravity\brain\fa4d98a0-17ba-4c97-8bec-e00b9f181fe8\.user_uploaded\media_1789959907771.png"
    create_ares_pdf(output_pdf, screenshot)

