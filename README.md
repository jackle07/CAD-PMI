# CAD PMI Studio (browser version)

Link the balloons on a drawing to the faces of a STEP model, define datums and GD&T, and export AP242 with the PMI attached.

Everything runs in the browser. Files you open are not uploaded, and links are saved only in the browser you use. The site opens with an invented sample bracket.

## Measuring paths for a CMM

1. Link a balloon to its faces in the Callout tab, then open the Paths tab.
2. Draw on the model: circles on cylinders and cones, curves or circles on planes, and points on any surface. The faces you can draw on are colored. A feature without a path gets automatic points.
3. Press Build measuring program. Points and moves are checked against the part, then features and characteristics are named after the balloon. You can change every name.
4. Download the program as DMIS, or the names and limits as CSV.

DMIS is meant for MCOSMOS (GEOPAK) through DMISPAK and for CALYPSO through its DMIS import option. Import has not been tested in either program yet. The program is **not proven on a machine**: fixtures, the table, the probe head and the real stylus are not checked. Set the part alignment, assign your qualified styli, simulate it and run it slowly first.

Curves are measured as single touch points, not scans.

## Limits

- STEP files up to 1.5 GB can be opened. Parts are read in small pieces, several at once. In testing on 4 processor cores, a made-up 190 MB file with 29,000 faces opened in about 100 seconds and used about 1.5 GB of memory.
- Assemblies (files with placed components) are still read in one step. Large ones are slow and can run out of memory.
- Links are tied to the model's file name and size in one browser. Export a CSV to keep a copy.
- Linear and angle sizes are not written to AP242. Use "Distance" for a linear dimension between faces.

## Run it locally

Serve this folder with any static web server, for example `python -m http.server`, and open the address it prints. Opening `index.html` directly does not work.

## Libraries

- [opencascade.js](https://github.com/donalffons/opencascade.js) 2.0.0-beta.b5ff984, LGPL-2.1, unmodified, in `vendor/opencascade`
- [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438, Apache-2.0, in `vendor/pdfjs`
- [three.js](https://github.com/mrdoob/three.js) r170, MIT, in `vendor`
