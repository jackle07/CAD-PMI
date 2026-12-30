// Every construction by what it makes: [name, what to click, operation, how many features (0 = as many as you like), wanted result].
export const RECIPES = {
  Point: [
    ['Where an axis or line meets a plane', 'an axis, line or cylinder, then a plane', 'intersect', 2, 'point'],
    ['Where two lines or axes meet', 'two lines, axes or cylinders', 'intersect', 2, 'point'],
    ['Where three planes meet', 'three planes', 'intersect', 3, 'point'],
    ['Where a line meets a circle, sphere or cylinder', 'the line, then the round feature', 'intersect', 2, 'point'],
    ['Where two circles meet', 'two circles in one plane', 'intersect', 2, 'point'],
    ['Projected onto a plane or axis', 'the point or hole circle, then the plane or axis', 'project', 2, 'point'],
    ['Middle between two points', 'two points, circles or spheres', 'symmetry', 2, 'point'],
    ['Centre', 'a circle, sphere, slot or plane', 'center', 1], ['Tip of a cone', 'a cone', 'apex', 1], ['At a distance along a line', 'a line', 'along', 1], ['Theoretical, type X, Y, Z', '', 'theoretical', -1],
  ],
  Line: [
    ['Where two planes meet', 'two planes', 'intersect', 2, 'line'],
    ['Axis projected onto a plane', 'a line, axis or cylinder, then a plane', 'project', 2, 'line'],
    ['Through points or holes (best fit)', 'two or more points, circles or spheres', 'fitline', 0],
    ['Axis of a round feature', 'a cylinder, cone, circle or slot', 'axis', 1],
    ['Middle between two axes', 'two lines, axes or cylinders', 'symmetry', 2, 'line'],
    ['Square to a plane, through a point', 'the plane, then the point', 'perpendicular', 2, 'line'],
    ['Parallel to an axis, through a point', 'the axis, then the point', 'parallel', 2, 'line'],
    ['From a point square to an axis', 'a point and an axis', 'dropline', 2], ['Tangent', 'two circles, or a point and a circle', 'tangent', 2], ['Theoretical, type X, Y, Z', '', 'theoline', -1],
  ],
  Circle: [
    ['Cylinder projected onto a plane', 'a cylinder, then a plane square to it', 'intersect', 2, 'circle'],
    ['Cylinder, cone or sphere cut by a plane', 'the round feature, then the plane', 'intersect', 2, 'circle'],
    ['Circle projected onto a plane', 'a circle, then a plane parallel to it', 'project', 2, 'circle'],
    ['Edge between a cone and a cylinder', 'two features on one axis', 'intersect', 2, 'circle'],
    ['Through points or holes, such as a bolt circle', 'three or more points or holes', 'fitcircle', 0],
    ['End of a cylinder or cone', 'a cylinder or cone', 'endcircle', 1], ['On a cone, at a diameter', 'a cone', 'coneat', 1], ['On a cone, at a distance from the tip', 'a cone', 'conedistance', 1],
    ['Fitted between two lines', 'two lines in one plane', 'tangentcircle', 2], ['Theoretical, type X, Y, Z', '', 'theocircle', -1],
  ],
  Plane: [
    ['Middle plane', 'two planes', 'symmetry', 2, 'plane'], ['Offset', 'a plane', 'offset', 1], ['Through points or holes (best fit)', 'three or more points, circles or spheres', 'fitplane', 0],
    ['Parallel to a plane, through a point', 'the plane, then the point', 'parallel', 2, 'plane'], ['Square to an axis, through a point', 'the axis, then the point', 'perpendicular', 2, 'plane'],
    ['Through two axes', 'two lines or axes', 'twolines', 2], ['Through a point and an axis', 'a point and an axis', 'pointline', 2], ['Through an axis, square to a plane', 'an axis and a plane', 'square', 2], ['Through an axis, at an angle', 'an axis and a plane', 'tilt', 2], ['Theoretical, type X, Y, Z', '', 'theoplane', -1],
  ],
  'Cylinder, cone, sphere': [
    ['Cylinder through circles', 'two or more circles on one axis', 'fitcylinder', 0], ['Cone through circles', 'two or more circles on one axis', 'fitcone', 0], ['Sphere through points', 'four or more points', 'fitsphere', 0], ['Ball sitting in a cone', 'a cone', 'conesphere', 1],
    ['Theoretical cylinder', '', 'theocylinder', -1], ['Theoretical sphere', '', 'theosphere', -1],
  ],
  'Move, copy, average': [
    ['Move', 'any feature', 'move', 1], ['Turn around an axis', 'the feature, then the axis', 'rotate', 2], ['Mirror', 'the feature, then the plane', 'mirror', 2],
    ['Average', 'two or more features of the same kind', 'average', 0], ['Highest, lowest, largest or smallest', 'two or more features', 'extreme', 0],
  ],
};
