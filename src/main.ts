import * as fs from "fs";
import { Lexer } from "./lexer.js";
import { Parser } from "./parser.js";
import { TypeChecker } from "./typechecker.js";
import { Desugarer } from "./desugarer.js";
import { CodeGenerator } from "./codegen.js";

function compile(source: string): string {
    // 1. 字句解析
    const lexer = new Lexer(source);
    const tokens = lexer.tokenize();

    // 2. 構文解析
    const parser = new Parser(tokens);
    const ast = parser.parseProgram();

    // 3. 型検査
    const typeChecker = new TypeChecker();
    typeChecker.checkProgram(ast);

    // 4. 脱糖（平坦化）
    const desugarer = new Desugarer();
    const desugaredAst = desugarer.desugarProgram(ast);

    // 5. コード生成
    const codegen = new CodeGenerator();
    return codegen.generate(desugaredAst);
}

function main() {
    const args = process.argv.slice(2);
    if (args.length === 0) {
        console.log("Usage: npx tsx src/main.ts <input.thk> [output.ahk]");
        process.exit(1);
    }

    const inputPath = args[0]!;
    const outputPath = args[1] || inputPath.replace(/\.thk$/, ".ahk");

    if (!fs.existsSync(inputPath)) {
        console.error(`Error: File not found: ${inputPath}`);
        process.exit(1);
    }

    try {
        console.log(`transpiling ${inputPath}...`);
        const source = fs.readFileSync(inputPath, "utf-8");
        
        const startTime = Date.now();
        const resultAhk = compile(source);
        const duration = Date.now() - startTime;

        fs.writeFileSync(outputPath, resultAhk, "utf-8");
        
        console.log(` transpile completed: ${outputPath} (${duration}ms)`);
    } catch (e) {
        console.error(`\n transpile Failed:`);
        if (e instanceof Error) {
            console.error(e.message);
        } else {
            console.error(e);
        }
        process.exit(1);
    }
}

main();