import { pdfShapeUtils } from './pdf-shape'
import { physicsShapeUtils } from './physics/shapes'

/** Every custom object an editor draws. Each editor (personal, local room, cloud room) registers all of them. */
export const boardShapeUtils = [...pdfShapeUtils, ...physicsShapeUtils]
