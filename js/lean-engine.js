// Starts the CAD engine with only the parts of its interface that reading and meshing need. The full build
// describes several thousand classes to JavaScript, which costs hundreds of MB for every engine started.
import initOpenCascade from '../vendor/opencascade/opencascade.full.js';

const CLASSES = new Set(`
  Adaptor3d_Surface BRepAdaptor_Surface BRepAdaptor_Surface_2 BRepMesh_DiscretRoot BRepMesh_IncrementalMesh
  BRepMesh_IncrementalMesh_2 BRep_Tool GeomAbs_SurfaceType Handle_Poly_Triangulation IFSelect_ReturnStatus
  Interface_Static Interface_TypedValue Message_ProgressRange Message_ProgressRange_1 MoniTool_TypedValue
  NCollection_BaseMap Poly_Triangle Poly_Triangulation STEPCAFControl_Writer STEPCAFControl_Writer_1
  STEPControl_Reader STEPControl_Reader_1 Standard_Transient TopAbs_Orientation TopAbs_ShapeEnum TopExp
  TopLoc_Location TopLoc_Location_1 TopTools_IndexedMapOfShape TopTools_IndexedMapOfShape_1 TopoDS TopoDS_Face
  TopoDS_Iterator TopoDS_Iterator_2 TopoDS_Shape XSControl_Reader gp_Ax1 gp_Cone gp_Cylinder gp_Dir gp_Pln gp_Pnt
  gp_Sphere gp_Torus gp_Trsf`.trim().split(/\s+/));

export async function startLeanEngine(module, wanted = CLASSES, onClass = null) {
  let memory = null;
  const kept = new Set();
  const text = (ptr) => {
    const heap = new Uint8Array(memory.buffer);
    let end = ptr >>>= 0;
    while (heap[end]) end++;
    return String.fromCharCode(...heap.subarray(ptr, end));
  };
  // Position of the name (or class) argument in the engine's registration calls.
  const rules = {
    __embind_register_class: (a) => { onClass?.(text(a[10]), a[0], a[3]); return wanted.has(text(a[10])) && Boolean(kept.add(a[0])); },
    __embind_register_enum: (a) => wanted.has(text(a[1])) && Boolean(kept.add(a[0])),
    __embind_register_enum_value: (a) => kept.has(a[0]),
    __embind_register_class_function: (a) => kept.has(a[0]),
    __embind_register_class_class_function: (a) => kept.has(a[0]),
    __embind_register_class_constructor: (a) => kept.has(a[0]),
    __embind_register_class_property: (a) => kept.has(a[0]),
  };
  return initOpenCascade({
    print: () => {}, printErr: () => {},
    instantiateWasm: (imports, done) => {
      for (const group of Object.values(imports)) {
        for (const [key, fn] of Object.entries(group)) {
          const keep = rules[fn.name];
          if (keep) group[key] = (...args) => { if (keep(args)) fn(...args); };
        }
      }
      WebAssembly.instantiate(module, imports).then((instance) => {
        memory = Object.values(instance.exports).find((x) => x instanceof WebAssembly.Memory);
        done(instance);
      });
      return {};
    },
  });
}
