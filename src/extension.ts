import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

// Global output channel
const outputChannel = vscode.window.createOutputChannel("Locale Translator");

export function activate(context: vscode.ExtensionContext) {

    let disposable = vscode.commands.registerCommand('locale-translator.translate', async (uri: vscode.Uri) => {
        
        // 1. Setup - Log quietly first (DO NOT OPEN WINDOW YET)
        outputChannel.clear();
        outputChannel.appendLine("--- Starting Batch Translation ---");

        let rootPath = uri ? uri.fsPath : undefined;
        if (!rootPath) {
            if (vscode.workspace.workspaceFolders) {
                rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
            } else {
                vscode.window.showErrorMessage('Please open a folder first.');
                return;
            }
        }

        outputChannel.appendLine(`Scanning directory: ${rootPath}`);

        // 2. Find files
        const enFiles = findAllEnJsonFiles(rootPath);
        outputChannel.appendLine(`Found ${enFiles.length} 'en.json' source files.`);

        if (enFiles.length === 0) {
            vscode.window.showErrorMessage(`No en.json files found in selected folder.`);
            outputChannel.show(); // Show log if we fail early
            return;
        }

        // 3. Ask User for Target Language (Now this won't close immediately)
        const targetLangCode = await vscode.window.showInputBox({ 
            prompt: `Found ${enFiles.length} source files. Enter target language code (e.g., 'ar', 'fr').`,
            value: "ar" // Pre-filled for convenience
        });

        if (!targetLangCode) {
            outputChannel.appendLine("User cancelled operation.");
            return; // Exit silently if user pressed Esc
        }

        // 4. NOW open the output window, after user input is done
        outputChannel.show(); 

        const targetFileName = `${targetLangCode}.json`;
        const targetLanguageName = getLanguageName(targetLangCode);

        // 5. Start Processing
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Translating to ${targetLanguageName}...`,
            cancellable: true
        }, async (progress, token) => {
            
            let successCount = 0;
            let errorCount = 0;
            let skippedCount = 0;

            for (let i = 0; i < enFiles.length; i++) {
                if (token.isCancellationRequested) {
                    outputChannel.appendLine("Operation cancelled by user.");
                    break;
                }

                const enPath = enFiles[i];
                const dir = path.dirname(enPath);
                const targetPath = path.join(dir, targetFileName);
                const displayPath = vscode.workspace.asRelativePath(targetPath);

                progress.report({ 
                    message: `Processing: ${displayPath}`, 
                    increment: (1 / enFiles.length) * 100 
                });

                try {
                    // Read Source
                    const rawEn = fs.readFileSync(enPath, 'utf-8');
                    let enContent;
                    try {
                        enContent = JSON.parse(rawEn);
                    } catch (e) {
                        throw new Error(`Invalid JSON in source file: ${enPath}`);
                    }
                    
                    // Read Target
                    let targetContent: any = {};
                    if (fs.existsSync(targetPath)) {
                        try {
                            targetContent = JSON.parse(fs.readFileSync(targetPath, 'utf-8'));
                        } catch (e) { 
                            outputChannel.appendLine(`Warning: Could not parse existing ${targetFileName}, starting fresh.`);
                            targetContent = {}; 
                        }
                    }

                    // Calculate Missing
                    const missingKeys = getMissingKeys(enContent, targetContent);
                    const missingCount = Object.keys(missingKeys).length;

                    if (missingCount > 0) {
                        outputChannel.appendLine(`[Translating] ${displayPath} - ${missingCount} keys missing...`);
                        
                        const translatedData = await translateWithAI(missingKeys, targetLanguageName);
                        
                        const finalContent = deepMerge(targetContent, translatedData);
                        fs.writeFileSync(targetPath, JSON.stringify(finalContent, null, 2), 'utf-8');
                        
                        outputChannel.appendLine(`[Success] Updated ${displayPath}`);
                        successCount++;
                    } else {
                        outputChannel.appendLine(`[Skipped] ${displayPath} is already up to date.`);
                        skippedCount++;
                    }

                } catch (error: any) {
                    outputChannel.appendLine(`[ERROR] Failed ${displayPath}`);
                    outputChannel.appendLine(`      >>> Reason: ${error.message}`);
                    if (error.cause) outputChannel.appendLine(`      >>> Cause: ${error.cause}`);
                    errorCount++;
                }
            }

            const summary = `Done! Updated: ${successCount}, Skipped: ${skippedCount}, Errors: ${errorCount}`;
            outputChannel.appendLine("--- " + summary + " ---");
            
            const action = await vscode.window.showInformationMessage(summary, errorCount > 0 ? "View Logs" : "OK");
            if (action === "View Logs") {
                outputChannel.show();
            }
        });
    });

    context.subscriptions.push(disposable);
}

// --- KEEP YOUR HELPER FUNCTIONS BELOW (same as before) ---
// findAllEnJsonFiles, getMissingKeys, deepMerge, getLanguageName, translateWithAI
// ... (Include the helpers from the previous code block here) ...

function findAllEnJsonFiles(dir: string, fileList: string[] = []) {
    try {
        const files = fs.readdirSync(dir);
        for (const file of files) {
            const filePath = path.join(dir, file);
            if (file === 'node_modules' || file.startsWith('.')) continue;

            const stat = fs.statSync(filePath);
            if (stat.isDirectory()) {
                findAllEnJsonFiles(filePath, fileList);
            } else {
                if (file === 'en.json') {
                    fileList.push(filePath);
                }
            }
        }
    } catch (e) {
        outputChannel.appendLine(`Error reading directory ${dir}: ${e}`);
    }
    return fileList;
}

function getMissingKeys(source: any, target: any): any {
    let missing: any = {};
    for (const key in source) {
        if (target[key] === undefined) {
            missing[key] = source[key];
        } else if (typeof source[key] === 'object' && source[key] !== null && !Array.isArray(source[key])) {
            const nestedMissing = getMissingKeys(source[key], target[key]);
            if (Object.keys(nestedMissing).length > 0) {
                missing[key] = nestedMissing;
            }
        }
    }
    return missing;
}

function deepMerge(target: any, source: any): any {
    if (typeof target !== 'object' || target === null) return source;
    for (const key of Object.keys(source)) {
        if (source[key] instanceof Object && key in target) {
            Object.assign(source[key], deepMerge(target[key], source[key]));
        }
    }
    Object.assign(target || {}, source);
    return target;
}

function getLanguageName(code: string): string {
    const languages: {[key: string]: string} = {
        "ar": "Arabic", "fr": "French", "es": "Spanish", "de": "German",
        "it": "Italian", "pt": "Portuguese", "ru": "Russian", "zh": "Chinese",
        "ja": "Japanese", "ko": "Korean", "tr": "Turkish", "hi": "Hindi"
    };
    return languages[code.toLowerCase()] || code;
}

async function translateWithAI(missingData: any, targetLanguage: string): Promise<any> {
    const config = vscode.workspace.getConfiguration('localeTranslator');
    
    const provider = config.get<string>('provider') || 'openai';
    const apiKey = config.get<string>('apiKey');
    let model = config.get<string>('model');
    const customEndpoint = config.get<string>('apiEndpoint');

    if (!apiKey) throw new Error("API Key is missing in VS Code Settings.");

    const systemPrompt = `
    You are a professional translator. 
    Translate the JSON values from English to ${targetLanguage}.
    Keep keys exactly the same. Do not translate {variables}.
    Return ONLY JSON.
    Data: ${JSON.stringify(missingData)}
    `;

    let url = '';
    let options: RequestInit = {};

    // Configure Request based on Provider
    if (provider === 'gemini') {
        if (!model) model = 'gemini-1.5-flash';
        url = customEndpoint ? `${customEndpoint}?key=${apiKey}` : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        options = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: systemPrompt }] }] })
        };
    } else {
        url = customEndpoint || 'https://api.openai.com/v1/chat/completions';
        options = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            body: JSON.stringify({
                model: model || "gpt-4o-mini",
                messages: [{ role: "user", content: systemPrompt }],
                temperature: 0.3
            })
        };
    }

    const response = await fetch(url, options);
    
    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`API Request Failed: ${response.status} - ${errorText}`);
    }
    
    const data: any = await response.json();
    let content = '';

    if (provider === 'gemini') {
        content = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    } else {
        content = data.choices?.[0]?.message?.content || '{}';
    }

    // Clean Markdown code blocks if AI returns them
    content = content.replace(/^```json\s*/, '').replace(/^```\s*/, '').replace(/```$/, '').trim();

try {
return JSON.parse(content);
} catch (e) {
throw new Error(`Failed to parse AI response: ${content.substring(0, 50)}...`);
}
}

export function deactivate() {}

