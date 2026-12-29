# CAD PMI Studio (browser version)

Link the balloons on a drawing to the faces of a STEP model, define datums and GD&T, and export AP242 with the PMI attached.

Everything runs in the browser. Files you open are not uploaded, and links are saved only in the browser you use. The site opens with an invented sample bracket.

## Limits

- Large STEP files are slow and can run out of browser memory. In testing, a 78 MB file with 24,500 faces took about 3 minutes and 2.4 GB of memory. For larger models, use the desktop version.
- Links are tied to the model's file name and size in one browser. Export a CSV to keep a copy.
- Linear and angle sizes are not written to AP242. Use "Distance" for a linear dimension between faces.

## Run it locally

Serve this folder with any static web server, for example `python -m http.server`, and open the address it prints. Opening `index.html` directly does not work.

## Libraries

- [opencascade.js](https://github.com/donalffons/opencascade.js) 2.0.0-beta.b5ff984, LGPL-2.1, unmodified, in `vendor/opencascade`
- [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438, Apache-2.0, in `vendor/pdfjs`
- [three.js](https://github.com/mrdoob/three.js) r170, MIT, in `vendor`
