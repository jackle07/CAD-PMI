# CAD PMI Studio (browser version)

Link the balloons on a drawing to the faces of a STEP model, define datums and GD&T, and export AP242 with the PMI attached.

Everything runs in the browser. Files you open are not uploaded. The site always opens with an invented sample bracket and its drawing, with nothing linked yet. **Open Files > Load finished example** shows the same part with everything done. **Undo** (Ctrl+Z) and **Redo** (Ctrl+Y) cover links, datums, callouts, features, paths and characteristics.

## Save and load a project

**Save Project** (Ctrl+S) puts everything in one `.cadpmi` file on your computer: the STEP file, the drawing, links, datums, features, paths, characteristics, callouts and saved views. **Load Project** opens it again. The 3D view is in the file too, so a large model opens much faster than from its STEP file. The app keeps nothing in the browser, so save before you leave. It warns you when there is unsaved work.

A `.cadpmi` file is an ordinary zip file. Rename it to `.zip` to take the STEP file and the drawing out.

## Features, paths and characteristics for a CMM

Work in any order. The panel on the right has three steps:

- **Features**: click faces on the model, or place a circle, line, point or curve. Select features to construct others from them: intersections, symmetry, projections, best fits, parallels, perpendiculars, offsets and more. Each picked feature can have its own measuring paths. Any feature can be a datum.
- **Characteristics**: sizes, distances, angles, X/Y/Z positions and all GD&T types, built on those features. Give one a balloon number, or click a balloon on the drawing first and choose its feature afterwards.
- **ZEISS points file**: load the points measured in CALYPSO (`.zmp`, saved as text) and the app builds the features that lie on the CAD, with their measuring paths.
- **Program**: build a DMIS file with the features, paths, constructions and characteristics by name.

The program is not proven on a machine. Moves are checked against the open CAD only, with its fixture if there is one, not the probe head or the table. The import into GEOPAK and CALYPSO still has to be tested. Older balloon links open as features and characteristics.

## Compare CAD and update the model

**Compare CAD** reads another version of the part next to the open one and shows what changed, side by side or on top of each other. Nothing in the project changes until you press **Update the model**.

- **CAD changes**: holes, planes, slots and other surfaces that are new, removed, moved or have another size.
- **Your work**: what happens to each feature, measuring path, characteristic and coordinate system. Balloons, datums, callouts and the drawing are kept. A nominal only changes where you tick it. For a feature that is not found you can click its face in the new CAD, keep it marked as missing, or remove it.
- **Part on a fixture**: the part is found also where it is turned or moved. Bodies that do not belong to the part are marked as fixture. They are darker in the 3D view, can be hidden, are left out of the automatic feature search and are included in the collision check of the program. X, Y and Z can still be counted from the zero of the old CAD.
- When the part looks alike in more than one position, choose the right one in the list. The app cannot know it.
- After an update you can go back to the earlier CAD for as long as the page is open. The project file keeps the newest CAD and the list of updates.

Faces are matched by shape and place, so other face numbers or faces cut differently by another CAD system are not reported as changes. Free-form faces are compared through the 3D view, so changes smaller than its accuracy are not found there.

## Links from the laptop app

Open the CAD model, then use **Open Files > Load laptop links**. Choose the `.links.json` file and the laptop app's 3D view of the same model (`web\.cache\<model>.<quality>.webmesh.bin`). Each linked face is found again by its place, size and area, because the two apps number faces differently. Faces that cannot be found with certainty are listed instead of guessed.

## Export

**Export AP242** offers two files. *CAD with PMI* holds the part, its tolerances and datums, visible callouts and views. *CAD with PMI, features and measuring paths* also holds every feature and path as named curves or points, on the layers "Features" and "Measuring paths". Circles are true circles. How a program shows them depends on that program, and MiCAT Planner has not been tested yet.

## Limits

- STEP files up to 1.5 GB can be opened. Parts are read in small pieces, several at once. In testing on 4 processor cores, a made-up 190 MB file with 29,000 faces opened in about 100 seconds and used about 1.5 GB of memory.
- Assemblies (files with placed components) are still read in one step. Large ones are slow and can run out of memory.
- Linear and angle sizes are not written to AP242. Use "Distance" for a linear dimension between faces.

## Run it locally

Serve this folder with any static web server, for example `python -m http.server`, and open the address it prints. Opening `index.html` directly does not work.

## Libraries

- [opencascade.js](https://github.com/donalffons/opencascade.js) 2.0.0-beta.b5ff984, LGPL-2.1, unmodified, in `vendor/opencascade`
- [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438, Apache-2.0, in `vendor/pdfjs`
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1, MIT, in `vendor/pdf-lib` (writes the balloons into the drawing)
- [Tesseract.js](https://github.com/naptha/tesseract.js) 7.0.0 with tesseract.js-core 7, Apache-2.0, and its English data (MIT), in `vendor/tesseract`. Loaded only to check text read from a picture; it runs in the browser
- [three.js](https://github.com/mrdoob/three.js) r170, MIT, in `vendor`
