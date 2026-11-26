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
part("F1", "Device:Polyfuse", "1.5A hold", "Fuse:Fuse_1206_3216Metric",
     {"1": "VBUS", "2": "+5V"}, mpn="Littelfuse 1206L150THYR (or equiv. 1206 PTC 1.5 A hold, 6 V)", block=b)
C("C1", "10u", "+5V", "GND", b, C0805)
C("C2", "100n", "+5V", "GND", b)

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
      "19": "CAN_MOSI",                   # IO11
      "20": "CAN_SCK",                    # IO12
      "21": "CAN_MISO",                   # IO13
      "22": "CAN_STBY",                   # IO14
      "9": "NFC_PWR_EN",                  # IO16
      "10": "NFC_PWR_FLT",                # IO17
      "12": "I2C_SDA",                    # IO8
      "11": "I2C_SCL",                    # IO18
      "25": "LED_STATUS",                 # IO48
      "37": "TXD0", "36": "RXD0"},
     mpn="Espressif ESP32-S3-WROOM-1-N8 (no PSRAM; N8R8 also fits — IO35-37 unused)", block=b)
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
      "22": "CAN_SCK", "23": "CAN_MOSI", "24": "CAN_MISO", "25": "CAN_CS"},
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

b = block("I2C header (legacy PN532 / expansion)")
part("J7", "Connector_Generic:Conn_01x04", "I2C",
     "Connector_JST:JST_PH_S4B-PH-K_1x04_P2.00mm_Horizontal",
     {"1": "+3V3", "2": "GND", "3": "I2C_SDA", "4": "I2C_SCL"}, mpn="JST S4B-PH-K-S", block=b)
R("R22", "4.7k", "+3V3", "I2C_SDA", b)
R("R23", "4.7k", "+3V3", "I2C_SCL", b)

b = block("Mechanical")
for i in range(1, 5):
    part(f"H{i}", "Mechanical:MountingHole", "M4", "MountingHole:MountingHole_4.3mm_M4", {}, block=b)

POWER_NETS = {"GND": "power:GND", "+5V": "power:+5V", "+3V3": "power:+3V3", "VBUS": "power:VBUS"}
PWR_FLAG_NETS = ["GND", "+5V", "VBUS", "AVDD1", "AVDD2", "AVDD3", "AVDD4"]  # nets driven only by passive pins

# Corrections to KiCad library symbols, applied to the copy embedded in the schematic.
# MCP251863 pin 20 (TXD) is an INPUT per datasheet DS20006624B Table 1-1; the KiCad 10
# library marks it as output, which makes ERC flag TXCAN→TXD as output-to-output.
SYMBOL_PIN_FIXES = [("Interface_CAN_LIN:MCP251863T-E-9PX", "20", "input")]
