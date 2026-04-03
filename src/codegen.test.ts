import { Lexer } from "./lexer.js";
import { Parser } from "./parser.js";
import { TypeChecker } from "./typechecker.js";
import { Desugarer } from "./desugarer.js";
import { CodeGenerator } from "./codegen.js";
import * as fs from "fs";

console.log("1. コード生成(CodeGen)テスト開始");

try {
    console.log("2. test.thk を読み込みます...");
    const code = fs.readFileSync("test.thk", "utf-8");
    
    console.log("3. Lexer -> Parser で AST を構築します...");
    const lexer = new Lexer(code);
    const ast = new Parser(lexer.tokenize()).parseProgram();

    console.log("4. TypeChecker で型検査を実行します...");
    const typeChecker = new TypeChecker();
    typeChecker.checkProgram(ast);
    console.log(" -> 型検査パス！");

    console.log("5. Desugarer で AST を平坦化(Core AST)します...");
    const desugarer = new Desugarer();
    const desugaredAst = desugarer.desugarProgram(ast);
    console.log(" -> 平坦化完了！");

    console.log("6. CodeGenerator で AHKv2 コードを生成します...");
    const codegen = new CodeGenerator();
    const ahkCode = codegen.generate(desugaredAst);
    console.log(" -> コード生成完了！");

    // 最終的なAHKファイルを書き出す
    const outFileName = "codegen.test.ahk";
    fs.writeFileSync(outFileName, ahkCode, "utf-8");
    console.log(`7. 🎉 最終的なAHKv2コードを ${outFileName} に書き出しました。`);
    console.log("   (出力されたファイルを開いて、AutoHotkey v2のコードとして成立しているか確認してください！)");

} catch (e) {
    console.error("\n❌ エラーが発生しました:\n");
    console.error(e instanceof Error ? e.message : e);
}