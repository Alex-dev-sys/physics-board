import { pdfShapeUtils } from './pdf-shape'
import { physicsShapeUtils } from './physics/shapes'

/** tldraw returns an empty picture if an export takes longer than this; large PDF and Word files need more than its 5 seconds. */
export const boardEditorOptions = { maxExportDelayMs: 120_000 }

/** Every custom object an editor draws. Each editor (personal, local room, cloud room) registers all of them. */
export const boardShapeUtils = [...pdfShapeUtils, ...physicsShapeUtils]
