/**
 * A parser for one function of x. Only the listed operations are understood;
 * nothing is passed to `eval` or `Function`.
 */
export type Expression =
 | { type: 'number'; value: number }
 | { type: 'x' }
 | { type: 'negate'; arg: Expression }
 | { type: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: Expression; right: Expression }
 | { type: 'call'; fn: FunctionName; arg: Expression }

const functions = {
 sin: Math.sin, cos: Math.cos, tan: Math.tan, tg: Math.tan, ctg: (v: number) => 1 / Math.tan(v),
 asin: Math.asin, acos: Math.acos, atan: Math.atan, arcsin: Math.asin, arccos: Math.acos, arctg: Math.atan,
 sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
 sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log: Math.log10, lg: Math.log10,
 floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
} satisfies Record<string, (value: number) => number>
type FunctionName = keyof typeof functions
const constants: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E }

export const expressionLimits = { length: 160, tokens: 120, depth: 24, points: 800 }

export class ExpressionError extends Error {}

type Token = { kind: 'number'; value: number } | { kind: 'name'; value: string } | { kind: 'symbol'; value: string }

function tokenize(source: string): Token[] {
 if (source.length > expressionLimits.length) throw new ExpressionError(`Выражение длиннее ${expressionLimits.length} символов`)
 const tokens: Token[] = []
 const text = source.replace(/·|×/g, '*').replace(/−/g, '-').replace(/\*\*/g, '^')
 let i = 0
 while (i < text.length) {
  const char = text[i]
  if (/\s/.test(char)) { i++; continue }
  const number = /^(\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?/i.exec(text.slice(i))
  if (number) {
   tokens.push({ kind: 'number', value: Number(number[0].replace(',', '.')) })
   i += number[0].length
  } else if (/[a-zа-яπ]/i.test(char)) {
   const name = /^[a-zа-яπ]+/i.exec(text.slice(i))![0]
   tokens.push({ kind: 'name', value: name.toLowerCase() })
   i += name.length
  } else if ('+-*/^()'.includes(char)) {
   tokens.push({ kind: 'symbol', value: char })
   i++
  } else throw new ExpressionError(`Непонятный символ «${char}»`)
  if (tokens.length > expressionLimits.tokens) throw new ExpressionError('Слишком сложное выражение')
 }
 return tokens
}

export function parseExpression(source: string): Expression {
 const tokens = tokenize(source)
 if (!tokens.length) throw new ExpressionError('Введите функцию от x')
 let position = 0
 const peek = () => tokens[position]
 const isSymbol = (value: string) => peek()?.kind === 'symbol' && peek()!.value === value
 const enter = (depth: number) => { if (depth > expressionLimits.depth) throw new ExpressionError('Слишком много вложенных скобок') }

 // sum := product (('+' | '-') product)*
 function sum(depth: number): Expression {
  enter(depth)
  let left = product(depth + 1)
  while (isSymbol('+') || isSymbol('-')) {
   const op = (tokens[position++] as { value: '+' | '-' }).value
   left = { type: 'binary', op, left, right: product(depth + 1) }
  }
  return left
 }
 // product := unary (('*' | '/') unary | implicit unary)*
 function product(depth: number): Expression {
  enter(depth)
  let left = unary(depth + 1)
  while (true) {
   if (isSymbol('*') || isSymbol('/')) {
    const op = (tokens[position++] as { value: '*' | '/' }).value
    left = { type: 'binary', op, left, right: unary(depth + 1) }
   } else if (peek() && (peek()!.kind !== 'symbol' || isSymbol('('))) {
    // 2x, 3(x + 1), x sin(x)
    left = { type: 'binary', op: '*', left, right: power(depth + 1) }
   } else return left
  }
 }
 // unary := '-' unary | '+' unary | power   (so -x^2 is -(x^2))
 function unary(depth: number): Expression {
  enter(depth)
  if (isSymbol('-')) { position++; return { type: 'negate', arg: unary(depth + 1) } }
  if (isSymbol('+')) { position++; return unary(depth + 1) }
  return power(depth + 1)
 }
 // power := atom ('^' unary)?   (right associative)
 function power(depth: number): Expression {
  enter(depth)
  const base = atom(depth + 1)
  if (isSymbol('^')) {
   position++
   return { type: 'binary', op: '^', left: base, right: unary(depth + 1) }
  }
  return base
 }
 // An argument without brackets takes the numbers, constants and x written next to it: sin 2πx, ln 2(x + 1).
 // Another function starts a new factor: sin x cos x is a product.
 function bareArgument(depth: number): Expression {
  enter(depth)
  const numeric = peek()?.kind === 'number'
  let arg = unary(depth + 1)
  while (true) {
   const next = peek()
   const operand = next?.kind === 'number' || next?.kind === 'name' && !Object.hasOwn(functions, next.value)
   if (!operand && !(numeric && isSymbol('('))) return arg
   arg = { type: 'binary', op: '*', left: arg, right: power(depth + 1) }
  }
 }
 function atom(depth: number): Expression {
  enter(depth)
  const token = tokens[position++]
  if (!token) throw new ExpressionError('Выражение обрывается')
  if (token.kind === 'number') return { type: 'number', value: token.value }
  if (token.kind === 'symbol') {
   if (token.value !== '(') throw new ExpressionError(`Лишний знак «${token.value}»`)
   const inner = sum(depth + 1)
   if (!isSymbol(')')) throw new ExpressionError('Не хватает закрывающей скобки')
   position++
   return inner
  }
  if (token.value === 'x') return { type: 'x' }
  if (Object.hasOwn(constants, token.value)) return { type: 'number', value: constants[token.value] }
  if (Object.hasOwn(functions, token.value)) {
   const fn = token.value as FunctionName
   // sin(x)^2 is (sin x)^2; without brackets, sin x^2 is sin(x^2) and sin 2x is sin(2x).
   return { type: 'call', fn, arg: isSymbol('(') ? atom(depth + 1) : bareArgument(depth + 1) }
  }
  throw new ExpressionError(`Неизвестное имя «${token.value}». Используйте x, числа и функции вроде sin, sqrt, ln`)
 }

 const result = sum(0)
 if (position < tokens.length) throw new ExpressionError(`Лишний знак «${tokens[position].value}»`)
 return result
}

export function evaluate(node: Expression, x: number): number {
 switch (node.type) {
  case 'number': return node.value
  case 'x': return x
  case 'negate': return -evaluate(node.arg, x)
  case 'call': return functions[node.fn](evaluate(node.arg, x))
  case 'binary': {
   const a = evaluate(node.left, x), b = evaluate(node.right, x)
   switch (node.op) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case '/': return a / b
    // Math.pow(NaN, 0) is 1, which would draw sqrt(x)^0 where the root is undefined.
    case '^': return Number.isNaN(a) ? NaN : Math.pow(a, b)
   }
  }
 }
}

export type Range = { xMin: number; xMax: number; yMin: number; yMax: number }
export type Point = { x: number; y: number }

/** Bisection steps for one pair of samples, and extra evaluations per sample for the whole curve. */
const continuityDepth = 60
const continuityBudget = 32

/**
 * Sample the function across the range. The line is split where the function
 * is undefined and where it is not continuous between two samples, as at an
 * asymptote, so branches such as those of 1/x are not joined, while a steep
 * but continuous line such as 1000x stays one piece.
 *
 * Between two samples whose values differ by more than a fraction of a pixel
 * on the plot, the interval is halved repeatedly, following the half with the
 * larger change. For a continuous function that change shrinks with the
 * interval; at a pole or a jump it does not. The number of halvings per pair
 * and the evaluations for the whole curve are bounded; when the budget runs
 * out, a jump across the plot from one sign to the other splits the line.
 */
export function sampleExpression(node: Expression, range: Range, points = 600): Point[][] {
 const count = Math.max(2, Math.min(expressionLimits.points, Number.isFinite(points) ? Math.floor(points) : 600))
 const yMin = Math.min(range.yMin, range.yMax), yMax = Math.max(range.yMin, range.yMax)
 const height = yMax - yMin
 const tolerance = (Number.isFinite(height) && height > 0 ? height : 1) * 1e-3
 let budget = count * continuityBudget
 /** Whether the function is continuous between two finite samples, as far as the plot can show. */
 const continuous = (a: Point, b: Point): boolean => {
  // Both ends beyond the same edge: whatever happens between them is not visible.
  if ((a.y > yMax && b.y > yMax) || (a.y < yMin && b.y < yMin)) return true
  let left = a, right = b
  for (let depth = 0; depth < continuityDepth; depth++) {
   if (Math.abs(right.y - left.y) <= tolerance) return true
   if (budget <= 0) return !(Math.sign(a.y) !== Math.sign(b.y) && Math.abs(b.y - a.y) > height)
   const x = left.x + (right.x - left.x) / 2
   // The interval cannot be split further in floating point.
   if (!(x > Math.min(left.x, right.x) && x < Math.max(left.x, right.x))) break
   budget--
   const y = evaluate(node, x)
   if (!Number.isFinite(y)) return false
   const middle = { x, y }
   if (Math.abs(y - left.y) >= Math.abs(right.y - y)) right = middle
   else left = middle
  }
  return Math.abs(right.y - left.y) <= tolerance
 }
 const segments: Point[][] = []
 let current: Point[] = []
 let previous: Point | null = null
 for (let i = 0; i <= count; i++) {
  const x = range.xMin + (range.xMax - range.xMin) * i / count
  const y = evaluate(node, x)
  if (!Number.isFinite(y)) {
   if (current.length) segments.push(current)
   current = []
   previous = null
   continue
  }
  if (previous && !continuous(previous, { x, y })) {
   if (current.length) segments.push(current)
   current = []
  }
  const point = { x, y }
  current.push(point)
  previous = point
 }
 if (current.length) segments.push(current)
 return segments
}
