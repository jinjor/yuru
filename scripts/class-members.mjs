// クラスの公開メソッドと、メンバーへのアクセスを AST から拾う。

import { Visitor } from "oxc-parser";

const FUNCTION_VALUE_TYPES = new Set(["FunctionExpression", "ArrowFunctionExpression"]);

// クラスの公開メソッド（private・protected でない、名前の決まったメソッド・getter・setter と、
// 関数を入れるプロパティ）。constructor は除く。基底クラスを持つクラスは数えない。基底クラスの
// 約束で公開しているメソッドは、呼ぶ側が基底クラスやライブラリの中にあって見えないため。
export function publicMethods(classNode) {
  if (classNode.superClass) {
    return [];
  }
  return classNode.body.body.filter(
    (member) =>
      (member.type === "MethodDefinition" ||
        (member.type === "PropertyDefinition" && FUNCTION_VALUE_TYPES.has(member.value?.type))) &&
      member.kind !== "constructor" &&
      !member.computed &&
      member.key.type === "Identifier" &&
      member.accessibility !== "private" &&
      member.accessibility !== "protected",
  );
}

// クラスがインスタンスごとに持つフィールド。static でなく関数を入れないプロパティと、constructor の
// 引数で宣言するもの。関数を入れるプロパティはメソッドとして数える。
export function instanceFields(classNode) {
  const members = classNode.body.body;
  const properties = members.filter(
    (member) =>
      member.type === "PropertyDefinition" &&
      !member.static &&
      !FUNCTION_VALUE_TYPES.has(member.value?.type),
  );
  const constructor = members.find(
    (member) => member.type === "MethodDefinition" && member.kind === "constructor",
  );
  const parameterProperties = (constructor?.value.params ?? []).filter(
    (param) => param.type === "TSParameterProperty",
  );
  return [...properties, ...parameterProperties];
}

// プログラムの中のクラス（名前のあるもの）。
export function namedClasses(program) {
  const classes = [];
  const visit = (node) => {
    if (node.id) {
      classes.push(node);
    }
  };
  new Visitor({ ClassDeclaration: visit, ClassExpression: visit }).visit(program);
  return classes;
}

// `x.name` で触れているメンバーの名前と位置。receiver は、何のメンバーに触れているかを表す名前
// （`sessions.find` なら sessions、`this.services.sessions.find` も sessions、`this.find` なら this）。
// 名前で表せないもの（`getSessions().find` など）は null。
export function memberAccesses(program) {
  const accesses = [];
  new Visitor({
    MemberExpression(node) {
      if (node.computed || node.property.type !== "Identifier") {
        return;
      }
      const object = node.object;
      const receiver =
        object.type === "Identifier"
          ? object.name
          : object.type === "MemberExpression" && !object.computed
            ? object.property.name
            : object.type === "ThisExpression"
              ? "this"
              : null;
      accesses.push({ name: node.property.name, start: node.start, receiver });
    },
  }).visit(program);
  return accesses;
}

// receiver が className のインスタンスかクラスそのものを指すか。Yuru のクラスのインスタンスを
// 入れる名前はクラス名で終わる（instance-names の決まり）ので、名前で見分けられる。
export function isReceiverOf(receiver, className) {
  return receiver !== null && receiver.toLowerCase().endsWith(className.toLowerCase());
}
