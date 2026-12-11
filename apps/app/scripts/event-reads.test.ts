import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A platform event is only good while its handler runs. React Native releases it afterwards (`nativeEvent` becomes null), so a read inside a state
// updater, a timer, a frame callback or a promise, or after an `await`, throws later and far from its cause: on Android a swipe of a card row
// replaced the whole screen with "Something went wrong". Read what you need into a const first, then defer the const.
//
// The rule is the cause, not a list of the ways to defer: a handler's event may be read only while the handler itself runs, or inside a function that is
// itself run at once (an array method's callback, a store's `setState`). A read inside any other nested function is late, whatever calls it. And the event
// itself may not leave the handler (stored in state or a ref, aliased, put in an object, passed on to a call that may keep it), because what is read from it
// later is late by the same rule. This scans the app's source for the whole class, so a new one fails here instead of on a phone.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

/** Methods whose function argument runs at once, inside the call. */
const SYNC_METHODS = /^(map|find|filter|some|every|forEach|reduce|reduceRight|flatMap|sort|toSorted|findIndex|findLast|findLastIndex|from)$/;
/** Calls that keep or defer the value they are handed: a React setter, a timer or frame callback, a promise, a queue, a store write. */
const KEEPS =
  /^(set[A-Z]\w*|setTimeout|setInterval|setImmediate|requestAnimationFrame|requestIdleCallback|queueMicrotask|runAfterInteractions|then|catch|finally|resolve|resolveWith|push|unshift|add|set|enqueue|emit|dispatch|post|send|startTransition|runOnJS|scheduleOnRN|bind)$/;
/** Wrappers that run the handler later than the event (a debounced or throttled handler gets the event after it was released). */
const LATER_WRAPPERS = /(debounce|throttle|defer|delay)/i;
/** A parameter typed as one of these is a platform event whatever it is called. */
const EVENT_TYPE =
  /(SyntheticEvent|LayoutChangeEvent|ScrollEvent|GestureResponderEvent|PointerEvent|KeyboardEvent|MouseEvent|TouchEvent|FocusEvent|ChangeEvent|WheelEvent|DragEvent)$/;
/** The name of a type reference without its generics or the namespace it is reached through (`React.KeyboardEvent<X>` is `KeyboardEvent`). */
const typeName = (text: string) => text.trim().replace(/<.*$/s, "").replace(/^.*\./, "");
/** The browser's own events are not released, so a bare `KeyboardEvent` is one of these unless it was imported from React. */
const DOM_EVENTS = /^(PointerEvent|KeyboardEvent|MouseEvent|TouchEvent|FocusEvent|WheelEvent|DragEvent)$/;
/** An untyped handler parameter (its type comes from the prop) is an event when it is read like one. */
const EVENT_NAME = /^(e|ev|evt|event)$/;
const EVENT_FIELD =
  /^(nativeEvent|target|currentTarget|key|code|shiftKey|ctrlKey|metaKey|altKey|clientX|clientY|pageX|pageY|locationX|locationY|timeStamp|persist)$/;

type FunctionNode = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;

const isFunction = (n: ts.Node): n is FunctionNode =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);

const isAsync = (fn: FunctionNode) => ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true;

const isWrapper = (n: ts.Node) => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n);

/** The node itself, or the outermost parentheses or cast around it. */
function outer(n: ts.Node): ts.Node {
  let at = n;
  while (at.parent && isWrapper(at.parent)) {
    at = at.parent;
  }
  return at;
}

/** The call this function is an argument of. */
function callOf(fn: ts.Node): ts.CallExpression | undefined {
  const at = outer(fn);
  const call = at.parent;
  return ts.isCallExpression(call) && call.arguments.includes(at as ts.Expression) ? call : undefined;
}

function calleeName(call: ts.CallExpression): string {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) {
    return callee.text;
  }
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
}

/** Whether a call runs the function it is given before it returns: an array method or a store's `setState`. */
function runsAtOnce(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) {
    return false;
  }
  if (SYNC_METHODS.test(callee.name.text)) {
    return true;
  }
  // a zustand store (`useThing.setState(updater)`) runs its updater now; a React setter or `this.setState` does not
  return callee.name.text === "setState" && ts.isIdentifier(callee.expression) && /^use[A-Z]/.test(callee.expression.text);
}

/** Whether `fn` is run by the code that holds it before that code returns: handed to a synchronous call, or called where it stands. */
function runsNow(fn: FunctionNode): boolean {
  const call = callOf(fn);
  if (call !== undefined && runsAtOnce(call)) {
    return true;
  }
  const at = outer(fn);
  return ts.isCallExpression(at.parent) && at.parent.expression === at;
}

/** Whether the function is the value of a JSX `on*` prop, which is what hands it a platform event. */
function isJsxHandler(fn: FunctionNode): boolean {
  const holder = outer(fn).parent;
  return ts.isJsxExpression(holder) && ts.isJsxAttribute(holder.parent) && /^on[A-Z]/.test(holder.parent.name.getText());
}

type Facts = {
  aliases: Set<string>;
  fromReact: Set<string>;
  sf: ts.SourceFile;
  judged: Map<ts.ParameterDeclaration, "sure" | "likely" | undefined>;
  aliasKinds: Map<string, "sure" | "likely" | undefined>;
};

/** The names in this file that stand for a platform event type: a local alias of one, and event types imported from React (so not the browser's). */
function factsOf(sf: ts.SourceFile): Facts {
  const aliases = new Set<string>();
  const fromReact = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isTypeAliasDeclaration(n) && EVENT_TYPE.test(typeName(n.type.getText(sf)))) {
      aliases.add(n.name.text);
    }
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^react(-native)?$/.test(n.moduleSpecifier.text)) {
      const named = n.importClause?.namedBindings;
      if (named !== undefined && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          fromReact.add(el.name.text);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { aliases, fromReact, sf, judged: new Map(), aliasKinds: new Map() };
}

/** Whether a typed parameter is a platform event. */
function typedEvent(type: ts.TypeNode, facts: Facts): boolean {
  const raw = type.getText(facts.sf).trim();
  const name = typeName(raw);
  if (facts.aliases.has(name)) {
    return true;
  }
  // a bare browser event type is the browser's (never released); the same name through `React.` or imported from react is React's
  if (DOM_EVENTS.test(raw) && !facts.fromReact.has(raw)) {
    return false;
  }
  return EVENT_TYPE.test(name);
}

/**
 * Whether `param` of `fn` is a platform event, judged by its type or, untyped, by what the function does with it. "sure" when typed, read as `.nativeEvent` or handed in by
 * an `on*` prop; "likely" when only its name and a field it is read for say so (a protocol message called `event` has a `code` too), which is judged for late reads
 * but not for being passed on.
 */
function isEventParam(fn: FunctionNode, param: ts.ParameterDeclaration, facts: Facts): "sure" | "likely" | undefined {
  if (!ts.isIdentifier(param.name)) {
    return undefined;
  }
  if (!facts.judged.has(param)) {
    facts.judged.set(param, judgeParam(fn, param, param.name.text, facts));
  }
  return facts.judged.get(param);
}

function judgeParam(fn: FunctionNode, param: ts.ParameterDeclaration, name: string, facts: Facts): "sure" | "likely" | undefined {
  if (param.type !== undefined) {
    return typedEvent(param.type, facts) ? "sure" : undefined;
  }
  const call = callOf(fn);
  if (call !== undefined && runsAtOnce(call)) {
    return undefined; // an array method's callback gets an element, not an event
  }
  let nativeRead = false;
  let eventRead = false;
  const walk = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) {
      nativeRead ||= n.name.text === "nativeEvent";
      eventRead ||= EVENT_FIELD.test(n.name.text);
    }
    ts.forEachChild(n, walk);
  };
  if (fn.body) {
    walk(fn.body);
  }
  // `.nativeEvent` is the mark of a platform event under any name; the usual names count when read like one or handed in by an `on*` prop
  if (nativeRead || (EVENT_NAME.test(name) && isJsxHandler(fn))) {
    return "sure";
  }
  return EVENT_NAME.test(name) && eventRead ? "likely" : undefined;
}

/** Whether `name` is declared in `fn`'s own body as a plain alias of an event parameter of `fn` (`const ev = e`, `const ev = e as X`): the alias is the event under another name. */
function aliasKind(fn: FunctionNode, name: string, facts: Facts): "sure" | "likely" | undefined {
  const key = `${fn.pos}:${name}`;
  if (!facts.aliasKinds.has(key)) {
    facts.aliasKinds.set(key, findAlias(fn, name, facts));
  }
  return facts.aliasKinds.get(key);
}

function findAlias(fn: FunctionNode, name: string, facts: Facts): "sure" | "likely" | undefined {
  // a function with no event parameter has no alias of one
  if (!fn.parameters.some((p) => isEventParam(fn, p, facts) !== undefined)) {
    return undefined;
  }
  let kind: "sure" | "likely" | undefined;
  const walk = (n: ts.Node) => {
    if (isFunction(n)) {
      return;
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer !== undefined) {
      const from = outerValue(n.initializer);
      const param = ts.isIdentifier(from) ? fn.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === from.text) : undefined;
      kind = param === undefined ? kind : isEventParam(fn, param, facts);
    }
    ts.forEachChild(n, walk);
  };
  if (fn.body) {
    walk(fn.body);
  }
  return kind;
}

/** The value inside parentheses and casts. */
function outerValue(n: ts.Expression): ts.Expression {
  let at = n;
  while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isNonNullExpression(at)) {
    at = at.expression;
  }
  return at;
}

/** The start of the first `await` that belongs to this function body itself (not to a function inside it). */
function findAwait(body: ts.Node | undefined, sf: ts.SourceFile): number | undefined {
  let first: number | undefined;
  const walk = (n: ts.Node) => {
    if (isFunction(n)) {
      return;
    }
    if (ts.isAwaitExpression(n)) {
      first = first === undefined ? n.getStart(sf) : Math.min(first, n.getStart(sf));
    }
    ts.forEachChild(n, walk);
  };
  if (body) {
    walk(body);
  }
  return first;
}

const isLoop = (n: ts.Node) => ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n);

/** Whether a use at `at` (in handler `fn` itself) comes after an `await`, or sits in a loop that awaits and so runs again after one. */
function afterAwait(fn: FunctionNode, at: ts.Node, sf: ts.SourceFile): boolean {
  if (!isAsync(fn)) {
    return false;
  }
  const first = findAwait(fn.body, sf);
  if (first !== undefined && first < at.getStart(sf)) {
    return true;
  }
  for (let up: ts.Node | undefined = at.parent; up && up !== fn; up = up.parent) {
    if (isLoop(up) && findAwait(up, sf) !== undefined) {
      return true;
    }
  }
  return false;
}

/** Whether a use of a handler's event parameter `id` happens after the handler returned (and how sure it is an event); undefined when `id` is not an event. */
function usedLate(id: ts.Identifier, facts: Facts): { late: boolean; sure: boolean } | undefined {
  let nested = false;
  let late = false;
  for (let up: ts.Node | undefined = id.parent; up; up = up.parent) {
    if (!isFunction(up)) {
      continue;
    }
    const param = up.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === id.text);
    const here = param === undefined ? aliasKind(up, id.text, facts) : isEventParam(up, param, facts);
    if (param !== undefined || here !== undefined) {
      const kind = here;
      if (kind === undefined) {
        return undefined;
      }
      const wrapper = callOf(up);
      return {
        late: late || (wrapper !== undefined && LATER_WRAPPERS.test(calleeName(wrapper))) || (!nested && afterAwait(up, id, facts.sf)),
        sure: kind === "sure",
      };
    }
    nested = true;
    late ||= !runsNow(up);
  }
  return undefined;
}

/** Whether this bare use of the event keeps it or hands it to code that may: an alias, a ref or store, a literal, or an argument to a call not run at once. */
function escapes(id: ts.Identifier): boolean {
  const at = outer(id);
  const parent = at.parent;
  if (ts.isVariableDeclaration(parent)) {
    return false; // `const ev = e` makes `ev` the event under another name (see `aliasKind`); taking its fields apart is a read
  }
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    // handing the event to a helper that reads it (a handler prop, `roomFrom(event)`) is the norm, and the helper's own parameter is judged by its type; what
    // keeps or defers whatever it is given (a React setter, a timer, a promise, a queue) is what the event must not be handed to
    return parent.expression !== at && KEEPS.test(calleeName(parent as ts.CallExpression));
  }
  if (ts.isBinaryExpression(parent)) {
    return parent.right === at && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken; // `ref.current = e`
  }
  return (
    ts.isPropertyAssignment(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isSpreadAssignment(parent)
  );
}

/** Whether this identifier is a use of a variable, not a property name, a declaration or a type. */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p)) {
    return p.expression === id;
  }
  if (ts.isPropertyAssignment(p)) {
    return p.initializer === id;
  }
  return !(
    ts.isParameter(p) ||
    ts.isVariableDeclaration(p) ||
    ts.isBindingElement(p) ||
    ts.isPropertySignature(p) ||
    ts.isJsxAttribute(p) ||
    ts.isTypeReferenceNode(p) ||
    ts.isFunctionDeclaration(p)
  );
}

/** What is wrong with this identifier as a use of a handler's event, if anything. */
function problemWith(n: ts.Identifier, facts: Facts): string | undefined {
  const use = usedLate(n, facts);
  if (use === undefined) {
    return undefined;
  }
  const parent = n.parent;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
    return use.late ? parent.getText(facts.sf) : undefined;
  }
  if (use.sure && escapes(n)) {
    return `${n.text} (the event is kept or passed on)`;
  }
  return use.late ? `${n.text} (the event is used late)` : undefined;
}

/** Every use of a handler's event that happens after the handler has returned, or that lets the event outlive it: `file:line: text`. */
export function lateEventReads(name: string, text: string): string[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const facts = factsOf(sf);
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    const problem = ts.isIdentifier(n) && isReference(n) ? problemWith(n, facts) : undefined;
    if (problem !== undefined) {
      const at = ts.isPropertyAccessExpression(n.parent) || ts.isElementAccessExpression(n.parent) ? n.parent : n;
      found.push(`${name}:${sf.getLineAndCharacterOfPosition(at.getStart(sf)).line + 1}: ${problem}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe("a platform event is read while its handler runs, never later", () => {
  it("finds the reads that crashed a swipe on Android", () => {
    const old = `const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => setRead((was) => ({ ...was, at: Math.round(event.nativeEvent.contentOffset.x) }));`;
    expect(lateEventReads("old.tsx", old)).toEqual(["old.tsx:1: event.nativeEvent"]);
    const untyped = `<ScrollView onScroll={(e) => setReach((was) => ({ ...was, x: e.nativeEvent.contentOffset.x }))} />`;
    expect(lateEventReads("untyped.tsx", untyped)).toHaveLength(1);
  });

  it("finds the other ways of reading late", () => {
    expect(lateEventReads("t.tsx", `const f = (e: LayoutChangeEvent) => { setTimeout(() => go(e.nativeEvent.layout.width), 10); };`)).toHaveLength(1);
    expect(lateEventReads("r.tsx", `const f = (e: GestureResponderEvent) => { requestAnimationFrame(() => go(e.nativeEvent.pageX)); };`)).toHaveLength(1);
    expect(lateEventReads("p.tsx", `const f = (e: NativeSyntheticEvent<X>) => { load().then(() => go(e.nativeEvent.x)); };`)).toHaveLength(1);
    expect(lateEventReads("a.tsx", `const f = async (e: NativeSyntheticEvent<X>) => { await load(); go(e.nativeEvent.x); };`)).toHaveLength(1);
  });

  it("lets the safe shapes through", () => {
    // read first, then defer the number
    expect(lateEventReads("ok1.tsx", `const f = (e: NativeSyntheticEvent<X>) => { const x = e.nativeEvent.x; setRead((was) => ({ ...was, x })); };`)).toEqual(
      [],
    );
    // a callback that runs at once, inside the handler
    expect(lateEventReads("ok2.tsx", `<V onAccessibilityAction={(e) => actions.find((a) => a.name === e.nativeEvent.actionName)?.run()} />`)).toEqual([]);
    // the read comes before the first await
    expect(lateEventReads("ok3.tsx", `const f = async (e: NativeSyntheticEvent<X>) => { const x = e.nativeEvent.x; await load(); go(x); };`)).toEqual([]);
    // data that merely happens to be called event is not a platform event
    expect(lateEventReads("ok4.ts", `const f = (event: ChatEvent) => { set((s) => ({ ...s, id: event.turnId })); };`)).toEqual([]);
  });

  it("finds every shape the first version of this scan missed", () => {
    const risky: Record<string, string> = {
      "a helper whose parameter has another name": `function handle(scrollEv) { setRead((was) => ({ ...was, x: scrollEv.nativeEvent.contentOffset.x })); }`,
      "an alias of the event type": `type Scroll = NativeSyntheticEvent<NativeScrollEvent>; const f = (e: Scroll) => { setRead((was) => ({ ...was, x: e.nativeEvent.contentOffset.x })); };`,
      "the event under another name": `const f = (e: NativeSyntheticEvent<X>) => { const ev = e; setTimeout(() => go(ev.nativeEvent.x), 10); };`,
      "the event stored in state": `const f = (e: NativeSyntheticEvent<X>) => { setLast(e); };`,
      "the event stored in a ref": `const f = (e: NativeSyntheticEvent<X>) => { lastRef.current = e; };`,
      "a handler that is debounced": `const f = debounce((e: NativeSyntheticEvent<X>) => { go(e.nativeEvent.x); }, 100);`,
      "after interactions": `const f = (e: NativeSyntheticEvent<X>) => { InteractionManager.runAfterInteractions(() => go(e.nativeEvent.x)); };`,
      "when an animation ends": `const f = (e: NativeSyntheticEvent<X>) => { Animated.timing(v, { toValue: 1 }).start(() => go(e.nativeEvent.x)); };`,
      "when the browser is idle": `const f = (e: NativeSyntheticEvent<X>) => { requestIdleCallback(() => go(e.nativeEvent.x)); };`,
      "handed to a timer as its argument": `const f = (e: NativeSyntheticEvent<X>) => { setTimeout(later, 0, e); };`,
      "in a loop that awaits, read before the await it comes back to": `const f = async (e: NativeSyntheticEvent<X>) => { for (const item of items) { go(e.nativeEvent.x); await save(item); } };`,
    };
    for (const [shape, code] of Object.entries(risky)) {
      expect(lateEventReads("risky.tsx", code), shape).not.toEqual([]);
    }
  });

  it("does not flag what is harmless", () => {
    // a store's updater runs inside the call
    expect(lateEventReads("h1.ts", `const f = (e: NativeSyntheticEvent<X>) => { useStore.setState((s) => ({ ...s, x: e.nativeEvent.x })); };`)).toEqual([]);
    // the browser's own events are never released
    expect(lateEventReads("h2.tsx", `window.addEventListener("keydown", (e: KeyboardEvent) => setKey(() => e.key));`)).toEqual([]);
    // an element of a list is not an event, whatever it is called
    expect(lateEventReads("h3.ts", `entries.forEach((e) => setTimeout(() => log(e.key)));`)).toEqual([]);
    // and the shapes that are fine: forwarding to a handler prop, reading into a const first, an alias that is only read now
    expect(lateEventReads("h4.tsx", `<V onLayout={(e) => { setBox({ w: e.nativeEvent.layout.width }); onLayout?.(e); }} />`)).toEqual([]);
    expect(
      lateEventReads("h5.tsx", `const f = (e: GestureResponderEvent) => { const ev = e as unknown as { shiftKey?: boolean }; go(ev.shiftKey); };`),
    ).toEqual([]);
  });

  it("holds for every file of the app", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(500);
    const late = files.flatMap((path) => lateEventReads(relative(SRC, path), readFileSync(path, "utf8")));
    expect(late).toEqual([]);
  }, 30_000);
});
