import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

// ビルドキャッシュの構造
interface BuildCache {
    [filepath: string]: {
        hash: string;
        imports: string[];
    };
}

export class Builder {
    private cachePath = ".typehotkey_cache.json";
    private cache: BuildCache = {};

    constructor() {
        if (fs.existsSync(this.cachePath)) {
            this.cache = JSON.parse(fs.readFileSync(this.cachePath, "utf-8"));
        }
    }

    private getFileHash(content: string): string {
        return crypto.createHash("sha256").update(content).digest("hex");
    }

    // 簡易的な import 解析 (正規表現で抜粋)
    private extractImports(content: string): string[] {
        const imports: string[] = [];
        const regex = /import\s+{[^}]+}\s+from\s+"([^"]+)"/g;
        let match;
        while ((match = regex.exec(content)) !== null) {
            if (match[1]) {
                imports.push(match[1]);
            }
        }
        return imports;
    }

    public buildFile(entryFile: string, force: boolean = false) {
        const fullPath = path.resolve(entryFile);
        const content = fs.readFileSync(fullPath, "utf-8");
        const currentHash = this.getFileHash(content);
        const dependencies = this.extractImports(content);

        let needsRebuild = force;

        // 1. 自分自身のハッシュが変わったか？
        if (!this.cache[fullPath] || this.cache[fullPath].hash !== currentHash) {
            needsRebuild = true;
        }

        // 2. 依存先（importしているファイル）が更新されたか再帰的にチェック
        for (const dep of dependencies) {
            // 拡張子補完 (例: "./math" -> "./math.thk")
            const depPath = path.resolve(path.dirname(fullPath), dep + ".thk");
            const depUpdated = this.checkDependency(depPath);
            if (depUpdated) needsRebuild = true;
        }

        if (needsRebuild) {
            console.log(`[Builder] 🔄 Compiling: ${entryFile}`);
            
            // --- ここに Lexer -> Parser -> TypeChecker -> Desugarer -> CodeGen の処理を入れる ---
            // const code = compilePipeline(content);
            // fs.writeFileSync(entryFile.replace(".thk", ".ahk"), code);

            // キャッシュを更新
            this.cache[fullPath] = {
                hash: currentHash,
                imports: dependencies
            };
            this.saveCache();
        } else {
            console.log(`[Builder] ⚡ Up-to-date: ${entryFile} (Skipped)`);
        }
    }

    private checkDependency(filePath: string): boolean {
        if (!fs.existsSync(filePath)) return false;
        const content = fs.readFileSync(filePath, "utf-8");
        const currentHash = this.getFileHash(content);
        
        if (!this.cache[filePath] || this.cache[filePath].hash !== currentHash) {
            // 依存先が古いのでビルドを走らせる
            this.buildFile(filePath); 
            return true;
        }
        return false;
    }

    private saveCache() {
        fs.writeFileSync(this.cachePath, JSON.stringify(this.cache, null, 2));
    }
}