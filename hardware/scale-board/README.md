# SpoolSync scale board

KiCad 10 project for the spool scale. It's built around an ESP32-S3-WROOM-1 with native USB-C for power, flashing and debug. It reads four load cells through 4× HX711, one per cell on channel A at gain 128. It drives the **Prusa OpenPrintTag NFC reader (FDM-M-NFC / "ANFC")** over CAN-FD.

## Status
- [x] Schematic: ERC clean (0 violations), and the exported netlist matches `tools/design.py`
- [ ] PCB placement
- [ ] Routing + DRC
- [ ] Gerbers, BOM and CPL for PCBWay
- [ ] Firmware: pin map + Cyphal/CAN-FD driver

## Files
| File | What |
|---|---|
| `scale-board.kicad_sch` | Schematic. **Generated; don't hand-edit.** Edit `tools/design.py` and run `python3 tools/gen_sch.py`. |
| `scale-board-schematic.pdf` | PDF export for quick review |
| `tools/design.py` | Single source of truth: parts, footprints, MPNs and pin→net maps |
| `tools/gen_sch.py` | design.py → .kicad_sch |

Check: `kicad-cli sch erc --severity-all scale-board.kicad_sch`

## NFC port (J6): matches Prusa's xBuddy Extension "PUB CAN"
Molex CLIK-Mate **502585-0470** (1.50 mm, right-angle). It takes Prusa's cable (plug 502578-0400).

| Pin | Signal |
|---|---|
| 1 | CAN− |
| 2 | CAN+ |
| 3 | GND |
| 4 | +5 V, switched by U9 (TPS2065C, firmware-enabled, fault-reported) |

Source: Prusa schematic `MK4-xBuddyExtension-06.pdf` p.10. That shows V_PUB_OUT from V_5V via an STMPS2141 500 mA switch. Prusa's spec for the NFC board is 5 VDC, 420 mA max.

Bus: Cyphal over CAN-FD frames at 125 kbit/s for both nominal and data phases (PUB6), so a classic-CAN controller can't be used. U8 is an MCP251863: CAN-FD controller and transceiver in one, on SPI, with a 40 MHz crystal. JP1 fits the 120 Ω termination.

## ESP32-S3 pin map
| GPIO | Function | | GPIO | Function |
|---|---|---|---|---|
| IO0 | BOOT button | | IO12 | CAN SCK |
| IO1 / IO2 | USB-C CC1 / CC2 sense (ADC) | | IO13 | CAN MISO |
| IO4 | HX711 PD_SCK (shared) | | IO14 | CAN STBY (high = standby) |
| IO5 / IO6 / IO7 / IO15 | HX711 DOUT 1–4 | | IO16 | NFC power enable (100k pull-down) |
| IO8 / IO18 | I2C SDA / SCL (J7) | | IO17 | NFC power fault (open-drain) |
| IO9 | CAN INT | | IO48 | Status LED |
| IO10 / IO11 | CAN CS / MOSI | | IO19 / IO20 | USB D− / D+ |

## Power
USB-C VBUS → F1 1.5 A PTC → +5 V. That feeds:
- the HX711 VSUP (their AVDD is ≈4.3 V through the PNP regulator)
- the MCP251863 transceiver
- the NFC port
- a TLV75733 1 A LDO → +3.3 V

Worst case is ≈0.9 A, so **use a USB-C charger**, not a USB 2.0 port. The firmware can read CC1/CC2 to see what the source advertises: ~0.4 V default, ~0.9 V 1.5 A, ~1.7 V 3 A.

## Load cell connectors (J2–J5, JST-PH 4-pin)
| Pin | Signal | Usual wire colour |
|---|---|---|
| 1 | E+ (AVDDn) | red |
| 2 | E− (GND) | black |
| 3 | S− | green |
| 4 | S+ | white |

Colours vary by manufacturer. Check your cell's datasheet.

## Library corrections
The KiCad 10 MCP251863 symbol marks pin 20 (TXD) as an output. The datasheet (DS20006624B, Table 1-1) says it's an input. The generator fixes this in the embedded copy (`SYMBOL_PIN_FIXES` in design.py).
