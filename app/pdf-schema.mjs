import { assetIdValidator, createShapePropsMigrationSequence, createTLSchema, DefaultColorStyle, defaultShapeSchemas } from '@tldraw/tlschema'
import { T } from '@tldraw/validate'

// The schema is shared by every editor, the local room server and the cloud
// validator. A new object type is added here first, so every reader knows it.

export const pdfCardHeight = 66
export const pdfShapeProps = {
 w: T.nonZeroNumber,
 h: T.positiveNumber,
 assetId: assetIdValidator,
 page: T.positiveInteger,
 compact: T.boolean,
}

/** Limits on what a physics object may hold, checked wherever a board is read. */
export const physicsLimits = { formula: 400, expression: 160, label: 24, unit: 12, axisLabel: 32 }

function text(max) {
 return T.string.check(value => {
  if (value.length > max) throw new Error(`Longer than ${max} characters`)
 })
}
const finite = T.number.check(value => {
 if (Math.abs(value) > 1e9) throw new Error('Out of range')
})

/** LaTeX source; geometry is its measured size at scale 1. */
export const formulaShapeProps = {
 latex: text(physicsLimits.formula),
 color: DefaultColorStyle,
 w: T.nonZeroNumber,
 h: T.nonZeroNumber,
 scale: T.nonZeroNumber,
}

/** A vector from the shape's origin to (dx, dy) on the page; physical values follow from the grid. */
export const vectorShapeProps = {
 dx: finite,
 dy: finite,
 label: text(physicsLimits.label),
 unit: text(physicsLimits.unit),
 perCell: T.nonZeroNumber,
 projections: T.boolean,
 color: DefaultColorStyle,
}

/** A plot of one function of x. */
export const graphShapeProps = {
 w: T.nonZeroNumber,
 h: T.nonZeroNumber,
 expression: text(physicsLimits.expression),
 xMin: finite,
 xMax: finite,
 yMin: finite,
 yMax: finite,
 step: T.nonZeroNumber,
 xLabel: text(physicsLimits.axisLabel),
 yLabel: text(physicsLimits.axisLabel),
 color: DefaultColorStyle,
}

// Each type starts at version 0. A later change to its props adds a step here
// that upgrades records saved by earlier versions.
export const formulaShapeMigrations = createShapePropsMigrationSequence({ sequence: [] })
export const vectorShapeMigrations = createShapePropsMigrationSequence({ sequence: [] })
export const graphShapeMigrations = createShapePropsMigrationSequence({ sequence: [] })

export const customShapeSchemas = {
 pdf: { props: pdfShapeProps },
 formula: { props: formulaShapeProps, migrations: formulaShapeMigrations },
 vector: { props: vectorShapeProps, migrations: vectorShapeMigrations },
 graph: { props: graphShapeProps, migrations: graphShapeMigrations },
}

/** Every shape type this version can read. */
export const boardShapeTypes = new Set([...Object.keys(defaultShapeSchemas), ...Object.keys(customShapeSchemas)])

export function createBoardSchema() {
 return createTLSchema({ shapes: { ...defaultShapeSchemas, ...customShapeSchemas } })
}
