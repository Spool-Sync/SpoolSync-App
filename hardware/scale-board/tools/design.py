"""SpoolSync scale board — circuit definition (single source of truth).

Every part is listed with its symbol, footprint, value, manufacturer part
number and a pin→net map.  gen_sch.py turns this into the KiCad schematic;
the PCB is built from the netlist KiCad exports from that schematic.

Pins are keyed by pin NUMBER (as in the KiCad symbol).  Pins left out of a
map get a no-connect flag.
"""

# Footprint shorthands
R0603 = "Resistor_SMD:R_0603_1608Metric"
C0603 = "Capacitor_SMD:C_0603_1608Metric"
C0805 = "Capacitor_SMD:C_0805_2012Metric"
LED0603 = "LED_SMD:LED_0603_1608Metric"

parts = []      # list of dicts
blocks = []     # (title, [refs])


def part(ref, sym, value, fp, pins, mpn="", desc="", block=None):
    parts.append(dict(ref=ref, sym=sym, value=value, fp=fp, pins=pins, mpn=mpn, desc=desc))
    if block is not None:
        blocks[block][1].append(ref)


def block(title):
    blocks.append((title, []))
    return len(blocks) - 1


def R(ref, val, a, b, blk, mpn=""):
    part(ref, "Device:R", val, R0603, {"1": a, "2": b}, mpn or f"0603 {val} 1%", block=blk)


def C(ref, val, a, b, blk, fp=C0603, mpn=""):
    part(ref, "Device:C", val, fp, {"1": a, "2": b}, mpn or f"{'0805' if fp == C0805 else '0603'} {val} X7R/X5R", block=blk)


# ─────────────────────────────── USB-C + power ───────────────────────────────
b = block("USB-C power + debug (ESP32-S3 native USB)")
part("J1", "Connector:USB_C_Receptacle_USB2.0_14P", "USB-C",
     "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12",
     {"A1": "GND", "B1": "GND", "A12": "GND", "B12": "GND", "SH": "GND",
      "A4": "VBUS", "A9": "VBUS", "B4": "VBUS", "B9": "VBUS",
      "A5": "CC1", "B5": "CC2",
      "A6": "USB_DP", "B6": "USB_DP", "A7": "USB_DN", "B7": "USB_DN"},
     mpn="HRO TYPE-C-31-M-12", block=b)
R("R1", "5.1k", "CC1", "GND", b)
R("R2", "5.1k", "CC2", "GND", b)
# CC voltage tells the firmware how much current the source offers
# (~0.4 V default USB, ~0.9 V 1.5 A, ~1.7 V 3 A).
R("R3", "1k", "CC1", "CC1_SENSE", b)
R("R4", "1k", "CC2", "CC2_SENSE", b)
part("U1", "Power_Protection:USBLC6-2SC6", "USBLC6-2SC6", "Package_TO_SOT_SMD:SOT-23-6",
     {"1": "USB_DN", "6": "USB_DN", "3": "USB_DP", "4": "USB_DP", "5": "VBUS", "2": "GND"},
     mpn="STMicro USBLC6-2SC6", block=b)
part("F1", "Device:Polyfuse", "2A hold", "Fuse:Fuse_1206_3216Metric",
     {"1": "VBUS", "2": "VBUS_F"}, mpn="Littelfuse 1206L200SLYR (or equiv. 1206 PTC 2 A hold, 6 V)", block=b)
C("C1", "10u", "+5V", "GND", b, C0805)
C("C2", "100n", "+5V", "GND", b)
# Power path: USB first, printer 5 V (J9, via JP3) as fallback.  The TPS2116 blocks reverse
# current on BOTH inputs, so USB never back-feeds the printer port and the printer never
# back-feeds the USB source.  Priority mode: MODE = VIN1, PR1 = VIN1/4 → USB selected while
# VBUS > 4.0 V.  ST (open drain) tells the firmware which input is active.  2.5 A max.
part("U15", "Power_Management:TPS2116DRL", "TPS2116DRL", "Package_TO_SOT_SMD:SOT-583-8",
     {"3": "VBUS_F", "5": "VBUS_F", "4": "PWR_PR1", "6": "V_PRINTER_JP",
      "2": "+5V", "7": "+5V", "1": "GND", "8": "PWR_SRC"},
     mpn="TI TPS2116DRLR (2.5 A power mux, reverse blocking)", block=b)
R("R34", "30k", "VBUS_F", "PWR_PR1", b)
R("R35", "10k", "PWR_PR1", "GND", b)
R("R36", "10k", "+3V3", "PWR_SRC", b)          # ST high = USB, low = printer
R("R37", "100k", "V_PRINTER_JP", "GND", b)     # keeps VIN2 defined while JP3 is open
C("C114", "1u", "VBUS_F", "GND", b)
C("C115", "1u", "V_PRINTER_JP", "GND", b)

b = block("3.3 V regulator")
part("U2", "Regulator_Linear:TLV75733PDBV", "TLV75733PDBV", "Package_TO_SOT_SMD:SOT-23-5",
     {"1": "+5V", "3": "+5V", "5": "+3V3", "2": "GND"}, mpn="TI TLV75733PDBVR (1 A LDO)", block=b)
C("C3", "1u", "+5V", "GND", b)
C("C4", "10u", "+3V3", "GND", b, C0805)
R("R5", "1k", "+3V3", "LED_PWR_A", b)
part("D1", "Device:LED", "PWR", LED0603, {"2": "LED_PWR_A", "1": "GND"}, mpn="0603 green LED", block=b)

# ─────────────────────────────────── MCU ─────────────────────────────────────
b = block("ESP32-S3 module")
part("U3", "RF_Module:ESP32-S3-WROOM-1", "ESP32-S3-WROOM-1-N8", "scale-board:ESP32-S3-WROOM-1_Via0.3mm",
     {"1": "GND", "40": "GND", "41": "GND", "2": "+3V3", "3": "ESP_EN",
      "27": "BOOT",                       # IO0 strapping: low at reset = download mode
      "13": "USB_DN", "14": "USB_DP",
      "39": "CC1_SENSE", "38": "CC2_SENSE",  # IO1 / IO2 (ADC1)
      "4": "HX_SCK",                      # IO4  shared HX711 clock
      "5": "HX_DOUT1", "6": "HX_DOUT2", "7": "HX_DOUT3", "8": "HX_DOUT4",  # IO5 IO6 IO7 IO15
      "17": "CAN_INT",                    # IO9
      "18": "CAN_CS",                     # IO10
      "19": "SPI_MOSI",                   # IO11
      "20": "SPI_SCK",                    # IO12
      "21": "SPI_MISO",                   # IO13
      "22": "CAN_STBY",                   # IO14
      "9": "NFC_PWR_EN",                  # IO16
      "10": "NFC_PWR_FLT",                # IO17
      "12": "I2C_SDA",                    # IO8
      "11": "I2C_SCL",                    # IO18
      "25": "LED_STATUS",                 # IO48
      "23": "NFC2_CS",                    # IO21  NFC reader 2 (external coil) BSS
      "31": "NFC2_IRQ",                   # IO38
      "28": "NFC1_CS",                    # IO35  NFC reader 1 (on-board coil) BSS
      "29": "NFC1_IRQ",                   # IO36
      "32": "CAN2_CS",                    # IO39  printer-port CAN controller
      "33": "CAN2_INT",                   # IO40
      "34": "CAN2_STBY",                  # IO41
      "35": "LED_RING",                   # IO42  WS2812 ring (on-board, then antenna board)
      "24": "LED_EXT",                    # IO47  external WS2812 strip
      "30": "PWR_SRC",                    # IO37  power source (U15 ST: high = USB)
      "37": "TXD0", "36": "RXD0"},
     mpn="Espressif ESP32-S3-WROOM-1-N8 (no PSRAM; N8R2 also fits. NOT N8R8/N16R8: octal PSRAM takes IO35-37)", block=b)
C("C5", "22u", "+3V3", "GND", b, C0805)
C("C6", "100n", "+3V3", "GND", b)
R("R6", "10k", "+3V3", "ESP_EN", b)
C("C7", "1u", "ESP_EN", "GND", b)
part("SW1", "Switch:SW_Push", "RESET", "Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A",
     {"1": "ESP_EN", "2": "GND"}, mpn="XKB TS-1187A-B-A-B", block=b)
R("R7", "10k", "+3V3", "BOOT", b)
part("SW2", "Switch:SW_Push", "BOOT", "Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A",
     {"1": "BOOT", "2": "GND"}, mpn="XKB TS-1187A-B-A-B", block=b)
R("R8", "1k", "LED_STATUS", "LED_STAT_A", b)
part("D2", "Device:LED", "STATUS", LED0603, {"2": "LED_STAT_A", "1": "GND"}, mpn="0603 blue LED", block=b)
part("TP1", "Connector:TestPoint", "TXD0", "TestPoint:TestPoint_Pad_D1.5mm", {"1": "TXD0"}, block=b)
part("TP2", "Connector:TestPoint", "RXD0", "TestPoint:TestPoint_Pad_D1.5mm", {"1": "RXD0"}, block=b)
part("TP3", "Connector:TestPoint", "GND", "TestPoint:TestPoint_Pad_D1.5mm", {"1": "GND"}, block=b)

# ───────────────────────────── Load cells (4× HX711) ─────────────────────────
for n in range(1, 5):
    b = block(f"Load cell {n} — HX711 (channel A, gain 128)")
    U, Q, J = f"U{3 + n}", f"Q{n}", f"J{1 + n}"
    av, fb, base = f"AVDD{n}", f"VFB{n}", f"HX_BASE{n}"
    sp, sn = f"CELL{n}_S+", f"CELL{n}_S-"
    part(U, "Analog_ADC:HX711", "HX711", "Package_SO:SOIC-16_3.9x9.9mm_P1.27mm",
         {"1": "+5V",        # VSUP
          "2": base,         # BASE → PNP regulator
          "3": av,           # AVDD (analog supply / bridge excitation)
          "4": fb,           # VFB
          "5": "GND",        # AGND
          "6": f"VBG{n}",    # bandgap bypass
          "7": sn, "8": sp,  # INA- / INA+
          "9": "GND", "10": "GND",   # INB unused → tied to AGND
          "11": "HX_SCK", "12": f"HX_DOUT{n}",
          "14": "GND",       # XI → GND: internal oscillator
          "15": "GND",       # RATE low: 10 SPS (lowest noise)
          "16": "+3V3"},     # DVDD = MCU logic level
         mpn="Avia HX711 (SOP-16)", block=b)
    part(Q, "Transistor_BJT:MMBT3906", "MMBT3906", "Package_TO_SOT_SMD:SOT-23",
         {"1": base, "2": "+5V", "3": av}, mpn="MMBT3906 (SOT-23 PNP)", block=b)
    # AVDD = 1.25 V × (R_top + R_bot) / R_bot = 1.25 × 28.2/8.2 ≈ 4.3 V
    R(f"R{7 + 2 * n}", "20k", av, fb, b)
    R(f"R{8 + 2 * n}", "8.2k", fb, "GND", b)
    C(f"C{4 + 4 * n}", "10u", av, "GND", b, C0805)
    C(f"C{5 + 4 * n}", "100n", av, "GND", b)
    C(f"C{6 + 4 * n}", "100n", f"VBG{n}", "GND", b)
    C(f"C{7 + 4 * n}", "100n", "+5V", "GND", b)
    # JST-PH 4: E+ E- S- S+  (red, black, green, white on most cells)
    part(J, "Connector_Generic:Conn_01x04", f"CELL{n}",
         "Connector_JST:JST_PH_S4B-PH-K_1x04_P2.00mm_Horizontal",
         {"1": av, "2": "GND", "3": sn, "4": sp}, mpn="JST S4B-PH-K-S", block=b)
# One shared 100n on DVDD rail near the HX711s
# (each chip already has VSUP/AVDD bypass above)

# ─────────────────────────── CAN-FD (Prusa NFC bus) ──────────────────────────
b = block("CAN-FD controller + transceiver (MCP251863) — Cyphal / PUB6, 125 kbit/s")
part("U8", "Interface_CAN_LIN:MCP251863T-E-9PX", "MCP251863T-E/9PX",
     "Package_DFN_QFN:VQFN-28-1EP_5x5mm_P0.5mm_EP3.25x3.25mm",
     {"1": "CAN_RXCAN", "11": "CAN_RXCAN",     # RXCAN ← RXD (controller ← transceiver)
      "28": "CAN_TXCAN", "20": "CAN_TXCAN",    # TXCAN → TXD
      "3": "CAN_INT",
      "4": "CAN_OSC2", "5": "CAN_OSC1",
      "7": "GND", "10": "GND",
      "13": "+5V",                              # VCC transceiver 4.5–5.5 V
      "14": "+3V3", "26": "+3V3",              # VIO, VDD
      "16": "CANL", "17": "CANH",
      "18": "CAN_STBY",                         # high/floating = standby (internal pull-up)
      "22": "SPI_SCK", "23": "SPI_MOSI", "24": "SPI_MISO", "25": "CAN_CS"},
     mpn="Microchip MCP251863T-E/9PX", block=b)
part("Y1", "Device:Crystal_GND24", "40MHz", "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm",
     {"1": "CAN_OSC1", "3": "CAN_OSC2", "2": "GND", "4": "GND"},
     mpn="40 MHz 3225 crystal, CL 8 pF, ±20 ppm (e.g. YXC X322540MSB4SI)", block=b)
C("C24", "12p", "CAN_OSC1", "GND", b, mpn="0603 12pF C0G")
C("C25", "12p", "CAN_OSC2", "GND", b, mpn="0603 12pF C0G")
C("C26", "100n", "+3V3", "GND", b)   # VDD
C("C27", "100n", "+3V3", "GND", b)   # VIO
C("C28", "100n", "+5V", "GND", b)    # VCC
C("C29", "4.7u", "+5V", "GND", b, C0805)
R("R17", "10k", "+3V3", "CAN_INT", b)
R("R30", "10k", "+3V3", "CAN_CS", b)          # shared SPI bus: all chip-selects idle high during boot
R("R18", "120", "CANH", "CAN_TERM", b, mpn="0603 120R 1% (0.25 W ok)")
part("JP1", "Jumper:SolderJumper_2_Bridged", "TERM",
     "Jumper:SolderJumper-2_P1.3mm_Bridged_RoundedPad1.0x1.5mm",
     {"1": "CAN_TERM", "2": "CANL"}, mpn="PCB solder jumper, closed (cut trace to remove 120R)", block=b)
part("D3", "Power_Protection:NUP2105L", "NUP2105L", "Package_TO_SOT_SMD:SOT-23",
     {"1": "CANH", "2": "CANL", "3": "GND"}, mpn="onsemi NUP2105LT1G (CAN ESD)", block=b)

b = block("NFC board port — Prusa PUB CAN pinout (1 CAN-, 2 CAN+, 3 GND, 4 +5 V)")
part("U9", "Power_Management:TPS2065CDBV", "TPS2065CDBV", "Package_TO_SOT_SMD:SOT-23-5",
     {"5": "+5V", "4": "NFC_PWR_EN", "1": "V_NFC", "3": "NFC_PWR_FLT", "2": "GND"},
     mpn="TI TPS2065CDBVR (1 A load switch)", block=b)
R("R19", "100k", "NFC_PWR_EN", "GND", b)     # NFC off until firmware enables it
R("R20", "10k", "+3V3", "NFC_PWR_FLT", b)
C("C30", "100n", "+5V", "GND", b)
C("C31", "10u", "V_NFC", "GND", b, mpn="0603 10uF 10V X5R")
R("R21", "2.2k", "V_NFC", "LED_NFC_A", b)
part("D4", "Device:LED", "NFC", LED0603, {"2": "LED_NFC_A", "1": "GND"}, mpn="0603 amber LED", block=b)
part("J6", "Connector_Generic_MountingPin:Conn_01x04_MountingPin", "NFC",
     "Connector_Molex:Molex_CLIK-Mate_502585-0470_1x04-1MP_P1.50mm_Horizontal",
     {"1": "CANL", "2": "CANH", "3": "GND", "4": "V_NFC", "MP": "GND"},
     mpn="Molex 502585-0470 (mates Prusa cable 502578-0400)", block=b)

# ───────────────────── NFC readers (2× ST25R3916B) ───────────────────────────
# Same reader family as the Prusa NFC board (ST25R3919B is pin-compatible here:
# pins 17-19 are left open).  SPI shares the MCP251863 bus (mode 1 vs mode 0,
# set per device in firmware).  VDD = VDD_TX = 5 V → 5 V supply mode (more RF
# power); VDD_IO = 3.3 V.
#   NFC1: coil etched on this board around the spool-holder base (AE1).
#   NFC2: external coil on J8 (e.g. hardware/nfc-antenna on a ≤10 cm lead).
# Matching values are computed starting points (target ≈15 Ω per side); each
# matching cap has a second "trim" cap in parallel for tuning on the first boards.
C0G = lambda v: f"0603 {v} C0G/NP0 50V"

def nfc_reader(tag, U, Y, Ls, Rcs, caps, cs, irq, match, b):
    """caps: 31 refs — VDD_IO, VDD×2, VDD_TX×2, VDD_D×2, VDD_A×2, VDD_RF×2, VDD_AM×2, AGD×2,
    XTAL×2, EMC C0 ×2, side-1 match (C1, C1 trim, C2, C2 trim), side-2 match, RX divider ×2 ×2."""
    n = lambda x: f"{tag}_{x}"
    c = iter(caps)
    part(U, "scale-board:ST25R3916B", "ST25R3916B-AQWT",
         "Package_DFN_QFN:UFQFPN-32-1EP_5x5mm_P0.5mm_EP3.5x3.5mm",
         {"1": "+3V3",                 # VDD_IO
          "8": "+5V", "10": "+5V",     # VDD, VDD_TX (must share the supply)
          "3": n("VDD_D"), "7": n("VDD_A"), "24": n("AGD"),
          "9": n("VDD_RF"), "14": n("VDD_RF"),   # VDD_DR fed from the VDD_RF regulator (DS Fig. 2)
          "11": n("VDD_AM"),
          "4": n("XTO"), "5": n("XTI"),
          "13": n("RFO1"), "15": n("RFO2"), "22": n("RFI1"), "23": n("RFI2"),
          "6": "GND", "12": "GND", "16": "GND", "21": "GND", "26": "GND", "33": "GND",
          "20": "GND",                 # I2C_EN low = SPI
          "27": irq, "29": cs, "30": "SPI_SCK", "31": "SPI_MOSI", "32": "SPI_MISO"},
         mpn="STMicro ST25R3916B-AQWT (ST25R3919B-AQWT also fits)", block=b)
    R(Rcs, "10k", "+3V3", cs, b)                  # keep the reader deselected while the ESP32 boots
    C(next(c), "100n", "+3V3", "GND", b)          # VDD_IO
    for net, big, small in (("+5V", "2.2u", "10n"), ("+5V", "2.2u", "10n"), (n("VDD_D"), "2.2u", "10n"),
                            (n("VDD_A"), "2.2u", "10n"), (n("VDD_RF"), "2.2u", "10n"),
                            (n("VDD_AM"), "2.2u", "22n"),          # 22 nF for AWS AM
                            (n("AGD"), "1u", "10n")):
        C(next(c), big, net, "GND", b); C(next(c), small, net, "GND", b)
    part(Y, "Device:Crystal_GND24", "27.12MHz", "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm",
         {"1": n("XTI"), "3": n("XTO"), "2": "GND", "4": "GND"},
         mpn="27.12 MHz 3225 crystal, CL 8 pF, ±20 ppm (e.g. YXC X322527MOB4SI)", block=b)
    C(next(c), "10p", n("XTI"), "GND", b, mpn=C0G("10pF")); C(next(c), "10p", n("XTO"), "GND", b, mpn=C0G("10pF"))
    # EMC low-pass (L0 470 nH / C0 180 pF, fc ≈ 17 MHz)
    c0s = [next(c), next(c)]
    for s, L, c0 in (("1", Ls[0], c0s[0]), ("2", Ls[1], c0s[1])):
        part(L, "Device:L", "470nH", "Inductor_SMD:L_0805_2012Metric", {"1": n(f"RFO{s}"), "2": n(f"EMC{s}")},
             mpn="0805 470nH wirewound, Q>=30 @13.56MHz, Isat>=0.5A (e.g. Coilcraft 0805CS-471XJL)", block=b)
        C(c0, "180p", n(f"EMC{s}"), "GND", b, mpn=C0G("180pF"))
    c1, c1t, c2, c2t = match
    for s in ("1", "2"):
        C(next(c), c1, n(f"EMC{s}"), n(f"ANT{s}"), b, mpn=C0G(c1 + "F"))
        C(next(c), c1t, n(f"EMC{s}"), n(f"ANT{s}"), b, mpn=C0G(c1t + "F") + " (tuning trim)")
        C(next(c), c2, n(f"ANT{s}"), "GND", b, mpn=C0G(c2 + "F"))
        C(next(c), c2t, n(f"ANT{s}"), "GND", b, mpn=C0G(c2t + "F") + " (tuning trim)")
    # receiver input divider (≈2 Vpp on RFI, max 3 Vpp)
    for s in ("1", "2"):
        C(next(c), "10p", n(f"EMC{s}"), n(f"RFI{s}"), b, mpn=C0G("10pF"))
        C(next(c), "68p", n(f"RFI{s}"), "GND", b, mpn=C0G("68pF"))

# NFC1 — on-board coil: 3 turns, Ø58 mm outer, 0.8/0.5 mm, ≈1.14 µH; R32/R33 1.5 Ω damping → Q ≈ 24
b = block("NFC reader 1 — ST25R3916B, coil etched around the spool-holder base (AE1)")
nfc_reader("NFC1", "U14", "Y4", ("L3", "L4"), "R31", [f"C{k}" for k in range(72, 103)],
           "NFC1_CS", "NFC1_IRQ", ("33p", "2.2p", "180p", "22p"), b)
R("R32", "1.5", "NFC1_ANT1", "NFC1_COIL1", b, mpn="0805 1.5R 1%")
R("R33", "1.5", "NFC1_ANT2", "NFC1_COIL2", b, mpn="0805 1.5R 1%")
for r in ("R32", "R33"):
    next(p for p in parts if p["ref"] == r)["fp"] = "Resistor_SMD:R_0805_2012Metric"
part("AE1", "Device:Antenna_Loop", "NFC coil 1.14uH", "scale-board:NFC_Coil_Holder",
     {"1": "NFC1_COIL1", "2": "NFC1_COIL2"}, mpn="PCB copper (not a part)", block=b)

# NFC2 — external coil on J8 (hardware/nfc-antenna: 44 mm 4-turn ≈1.4 µH + 10 cm lead, Q≈23)
b = block("NFC reader 2 — ST25R3916B, external coil on J8 (antenna board)")
nfc_reader("NFC2", "U10", "Y2", ("L1", "L2"), "R24", [f"C{k}" for k in range(32, 63)],
           "NFC2_CS", "NFC2_IRQ", ("27p", "3.3p", "120p", "27p"), b)
# Antenna board link: RF pair + supply/data for its LED ring (chained after the on-board ring)
part("J8", "Connector_Generic:Conn_01x05", "ANT",
     "Connector_JST:JST_PH_S5B-PH-K_1x05_P2.00mm_Horizontal",
     {"1": "NFC2_ANT1", "2": "NFC2_ANT2", "3": "GND", "4": "LED_RING_OUT", "5": "+5V"},
     mpn="JST S5B-PH-K-S", block=b)

# ─────────────────────────── Round board geometry ────────────────────────────
# Ø160 mm disc.  Edge blocks sit on angles (degrees, 0 = right, counter-clockwise)
# that are multiples of 7.5° — the pitch of the outer LED ring (≈10 mm at r = 76.6).
BOARD_R = 80.0
OUTER_RING_R, OUTER_STEP = 76.6, 7.5
EDGE = {  # ref: (angle, half-width along the edge in mm)
    "U3": (90.0, 18.5), "J1": (60.0, 5.4),  "J6": (30.0, 6.3),     # U3: antenna keep-out is ±24 mm wide
    "J9": (120.0, 6.3), "J7": (150.0, 5.5), "J10": (180.0, 4.5), "J8": (210.0, 6.5),
    "J2": (232.5, 5.5), "J3": (255.0, 5.5), "J4": (277.5, 5.5), "J5": (300.0, 5.5),
}
def outer_ring_angles():
    import math
    out = []
    for k in range(int(360 / OUTER_STEP)):
        a = k * OUTER_STEP
        if a == 0: continue                                    # leave 0° clear (inner-ring/coil feed side)
        if any(abs((a - ea + 180) % 360 - 180) * math.pi / 180 * OUTER_RING_R < hw + 2.0 for ea, hw in EDGE.values()):
            continue
        out.append(a)
    return out

# ───────────────── On-board LED ring (around the NFC1 coil) ──────────────────
# 12× WS2812B-2020 on OPEN +5V/GND arcs (a closed ring around the coil would be a
# shorted turn).  Chain: U12 buffer → D7 … D18 (inner ring) → edge ring → J8 pin 4 (antenna board).
N_RING = 12
b = block("LED ring — 12× WS2812B-2020 around the NFC1 coil")
for k in range(N_RING):
    part(f"D{7 + k}", "LED:WS2812B-2020", "WS2812B-2020", "LED_SMD:LED_WS2812B-2020_PLCC4_2.0x2.0mm",
         {"3": "LED_RING_DIN" if k == 0 else f"LED_RING_{k}",
          "1": f"LED_RING_{k + 1}", "2": "GND", "4": "+5V"}, mpn="Worldsemi WS2812B-2020", block=b)
    if k < N_RING - 1:
        C(f"C{103 + k}", "100n", "+5V", "GND", b)

# Outer edge ring, continuing the same chain counter-clockwise from 7.5°, then out to J8 pin 4.
OUTER = outer_ring_angles()
N_OUTER = len(OUTER)
b = block(f"LED edge ring — {N_OUTER}× WS2812B-2020 around the board edge (between the connectors)")
for k in range(N_OUTER):
    i = N_RING + k
    part(f"D{7 + i}", "LED:WS2812B-2020", "WS2812B-2020", "LED_SMD:LED_WS2812B-2020_PLCC4_2.0x2.0mm",
         {"3": f"LED_RING_{i}", "1": f"LED_RING_{i + 1}" if k < N_OUTER - 1 else "LED_RING_OUT",
          "2": "GND", "4": "+5V"}, mpn="Worldsemi WS2812B-2020", block=b)
    C(f"C{200 + k}", "100n", "+5V", "GND", b)

# ───────────────────── Addressable LEDs (WS2812 / SK6812) ────────────────────
b = block("Addressable LED outputs — 3.3 V → 5 V data buffers (LED ring, external strip)")
for U, R_, src, dst, out in (("U12", "R25", "LED_RING", "LED_RING_DIN", "ring"),
                            ("U13", "R26", "LED_EXT", "LED_EXT_DIN", "external")):
    part(U, "74xGxx:74AHCT1G125", "74AHCT1G125", "Package_TO_SOT_SMD:SOT-23-5",
         {"1": "GND", "2": src, "3": "GND", "4": f"{src}_BUF", "5": "+5V"},
         mpn="TI SN74AHCT1G125DBVR (TTL input: 3.3 V in, 5 V out)", block=b)
    R(R_, "33", f"{src}_BUF", dst, b)
C("C63", "100n", "+5V", "GND", b); C("C64", "100n", "+5V", "GND", b)
C("C65", "10u", "+5V", "GND", b, C0805)       # at the external strip connector
part("J10", "Connector_Generic:Conn_01x03", "LED",
     "Connector_JST:JST_PH_S3B-PH-K_1x03_P2.00mm_Horizontal",
     {"1": "+5V", "2": "LED_EXT_DIN", "3": "GND"}, mpn="JST S3B-PH-K-S", block=b)

# ───────────────── Printer port: 2nd CAN-FD node (NFC-board emulation) ───────
# Plugs into the printer's PUB port with the stock Prusa cable; firmware answers
# as the Prusa NFC (ANFC) Cyphal node.  Separate controller so the printer bus
# never sees the real Prusa NFC board on J6.
b = block("Printer port — MCP251863 #2, Prusa PUB pinout (1 CAN-, 2 CAN+, 3 GND, 4 +5 V from printer)")
part("U11", "Interface_CAN_LIN:MCP251863T-E-9PX", "MCP251863T-E/9PX",
     "Package_DFN_QFN:VQFN-28-1EP_5x5mm_P0.5mm_EP3.25x3.25mm",
     {"1": "CAN2_RXCAN", "11": "CAN2_RXCAN", "28": "CAN2_TXCAN", "20": "CAN2_TXCAN",
      "3": "CAN2_INT", "4": "CAN2_OSC2", "5": "CAN2_OSC1", "7": "GND", "10": "GND",
      "13": "+5V", "14": "+3V3", "26": "+3V3", "16": "CAN2L", "17": "CAN2H", "18": "CAN2_STBY",
      "22": "SPI_SCK", "23": "SPI_MOSI", "24": "SPI_MISO", "25": "CAN2_CS"},
     mpn="Microchip MCP251863T-E/9PX", block=b)
part("Y3", "Device:Crystal_GND24", "40MHz", "Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm",
     {"1": "CAN2_OSC1", "3": "CAN2_OSC2", "2": "GND", "4": "GND"},
     mpn="40 MHz 3225 crystal, CL 8 pF, ±20 ppm (e.g. YXC X322540MSB4SI)", block=b)
C("C66", "12p", "CAN2_OSC1", "GND", b, mpn="0603 12pF C0G"); C("C67", "12p", "CAN2_OSC2", "GND", b, mpn="0603 12pF C0G")
C("C68", "100n", "+3V3", "GND", b); C("C69", "100n", "+3V3", "GND", b)
C("C70", "100n", "+5V", "GND", b); C("C71", "4.7u", "+5V", "GND", b, C0805)
R("R27", "10k", "+3V3", "CAN2_INT", b)
R("R28", "10k", "+3V3", "CAN2_CS", b)
R("R29", "120", "CAN2H", "CAN2_TERM", b, mpn="0603 120R 1% (0.25 W ok)")
part("JP2", "Jumper:SolderJumper_2_Open", "TERM2",
     "Jumper:SolderJumper-2_P1.3mm_Open_RoundedPad1.0x1.5mm",
     {"1": "CAN2_TERM", "2": "CAN2L"},
     mpn="PCB solder jumper, open (printer side is normally terminated by the end node; bridge if we are the end)", block=b)
part("D5", "Power_Protection:NUP2105L", "NUP2105L", "Package_TO_SOT_SMD:SOT-23",
     {"1": "CAN2H", "2": "CAN2L", "3": "GND"}, mpn="onsemi NUP2105LT1G (CAN ESD)", block=b)
# Optional: run the scale from the printer's 5 V (no USB) — bridge JP3 (feeds U15 VIN2)
part("JP3", "Jumper:SolderJumper_2_Open", "PRN5V",
     "Jumper:SolderJumper-2_P1.3mm_Open_RoundedPad1.0x1.5mm",
     {"1": "V_PRINTER", "2": "V_PRINTER_JP"}, mpn="PCB solder jumper, open (bridge to power the board from the printer)", block=b)
part("J9", "Connector_Generic_MountingPin:Conn_01x04_MountingPin", "PRINTER",
     "Connector_Molex:Molex_CLIK-Mate_502585-0470_1x04-1MP_P1.50mm_Horizontal",
     {"1": "CAN2L", "2": "CAN2H", "3": "GND", "4": "V_PRINTER", "MP": "GND"},
     mpn="Molex 502585-0470 (Prusa PUB cable 502578-0400)", block=b)

b = block("I2C header (legacy PN532 / expansion)")
part("J7", "Connector_Generic:Conn_01x04", "I2C",
     "Connector_JST:JST_PH_S4B-PH-K_1x04_P2.00mm_Horizontal",
     {"1": "+3V3", "2": "GND", "3": "I2C_SDA", "4": "I2C_SCL"}, mpn="JST S4B-PH-K-S", block=b)
R("R22", "4.7k", "+3V3", "I2C_SDA", b)
R("R23", "4.7k", "+3V3", "I2C_SCL", b)

b = block("Mechanical")
for i in range(1, 5):
    part(f"H{i}", "Mechanical:MountingHole", "M4", "MountingHole:MountingHole_4.3mm_M4", {}, block=b)
# Prusa CORE One spool holder (printables 1167816, spool-holder-r1): Ø46.4 base with
# 4× Ø2.7 holes on a 26 mm square (M3 thread-forming screws) and two 7.5×2.4 locating keys
# at ±13.7 mm.  One footprint: holes + key slots + a Ø47.4 courtyard (no parts under the base).
part("H5", "Mechanical:MountingHole", "CORE One spool holder", "scale-board:SpoolHolder_CoreOne", {}, block=b)

POWER_NETS = {"GND": "power:GND", "+5V": "power:+5V", "+3V3": "power:+3V3", "VBUS": "power:VBUS"}
PWR_FLAG_NETS = ["GND", "VBUS", "VBUS_F", "V_PRINTER", "V_PRINTER_JP", "AVDD1", "AVDD2", "AVDD3", "AVDD4"]  # nets driven only by passive pins

# Corrections to KiCad library symbols, applied to the copy embedded in the schematic.
# MCP251863 pin 20 (TXD) is an INPUT per datasheet DS20006624B Table 1-1; the KiCad 10
# library marks it as output, which makes ERC flag TXCAN→TXD as output-to-output.
SYMBOL_PIN_FIXES = [("Interface_CAN_LIN:MCP251863T-E-9PX", "20", "input"),
                    # SDO is high-Z while nCS is high (shared SPI bus)
                    ("Interface_CAN_LIN:MCP251863T-E-9PX", "24", "tri_state")]
