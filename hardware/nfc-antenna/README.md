# SpoolSync NFC antenna (rev A)

13.56 MHz loop antenna + WS2812B-2020 LED ring for the ST25R3916B reader on the
[scale board](../scale-board). 58 × 66 mm, 2 layers, 4× M3. Everything is generated:

    python3 tools/gen.py      # place → route → DRC → loop check → fab/ → renders/

| | |
|---|---|
| Coil | 44 × 44 mm square spiral, 4 turns, 0.8 mm / 0.5 mm, F.Cu (inner end returns on B.Cu), ≈1.39 µH |
| Damping | R1, R2 = 2.2 Ω in series with each leg → Q ≈ 23 |
| LEDs | 8× WS2812B-2020 at r = 11 mm, 7× 100 nF, data in via R3 33 Ω; +5V / GND are **open** arcs |
| J1 (JST-PH 5) | 1 ANT1, 2 ANT2, 3 GND, 4 LED DIN, 5 +5V — same order as scale-board J8 |

Lead: a 5-wire JST-PH cable, **≤ 10 cm**, with the ANT1/ANT2 pair twisted. The
cable is part of the tuned circuit. If it changes, re-tune.

**No copper pours.** Any closed copper loop inside the coil acts as a shorted
turn and kills the field. `tools/loopcheck.py` fails the build if any net
(other than the coil) encloses an area.

## Tuning (first boards)

The matching network sits on the scale board: C51–C58, the series 27 p + 3.3 p
and parallel 120 p + 27 p caps per side. The values are computed for this coil
and the 10 cm lead, targeting about 15 Ω per side, so expect one trim round.
- Best: a NanoVNA across J8 pins 1–2 with the reader unpowered. Set the series
  caps so the antenna resonates at 13.56 MHz, then set the parallel caps for
  the target impedance.
- Without a VNA: in firmware, read the ST25R3916B's *Measure amplitude* and
  *Measure phase* while stepping the trim caps. Peak amplitude with phase near
  the middle of the range is close enough.

Do not mount the antenna on or near metal. Leave at least 10 mm to steel or
aluminium, or use a ferrite sheet behind it.

## PCBWay

2 layers, 1.6 mm, HASL lead-free or ENIG, 1 oz. Assembly: top side only.
Upload `fab/nfc-antenna-gerbers.zip`, `fab/nfc-antenna-BOM.csv` and
`fab/nfc-antenna-CPL.csv`. J1 is THT.
