import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

export type BackupResult = {
  status: "completed";
  path: string;
  bytes: number;
  sha256: string;
  quickCheck: "ok";
};

export type BackupOptions = {
  databasePath: string;
  outputPath: string;
  recipient: string;
  temporaryRoot?: string;
};

export async function createEncryptedBackup(options: BackupOptions): Promise<BackupResult> {
  const outputPath = path.resolve(options.outputPath);
  const outputDirectory = path.dirname(outputPath);
  const temporaryRoot = path.resolve(options.temporaryRoot ?? os.tmpdir());
  let temporaryDirectory: string | undefined;
  let encryptedTemporaryPath: string | undefined;
  let ageProcess: ChildProcess | undefined;
  let interrupted = false;
  const onSigterm = (): void => {
    interrupted = true;
    ageProcess?.kill("SIGTERM");
  };
  process.once("SIGTERM", onSigterm);

  try {
    validateRecipient(options.recipient);
    requireNewOutput(outputPath);
    requireDirectory(outputDirectory);
    requireDirectory(temporaryRoot);

    temporaryDirectory = fs.mkdtempSync(path.join(temporaryRoot, "alh-backup-"));
    fs.chmodSync(temporaryDirectory, 0o700);
    const snapshotPath = path.join(temporaryDirectory, "snapshot.db");
    createSnapshot(options.databasePath, snapshotPath);
    fs.chmodSync(snapshotPath, 0o600);
    verifySnapshot(snapshotPath);
    if (interrupted) throw new Error("backup interrupted");

    encryptedTemporaryPath = path.join(
      outputDirectory,
      `.${path.basename(outputPath)}.${crypto.randomUUID()}.tmp`,
    );
    await encryptSnapshot(options.recipient, snapshotPath, encryptedTemporaryPath, (child) => {
      ageProcess = child;
    });
    ageProcess = undefined;
    if (interrupted) throw new Error("backup interrupted");

    fs.chmodSync(encryptedTemporaryPath, 0o600);
    const bytes = fs.statSync(encryptedTemporaryPath).size;
    const sha256 = sha256File(encryptedTemporaryPath);
    fsyncFile(encryptedTemporaryPath);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    if (interrupted) throw new Error("backup interrupted");
    fs.linkSync(encryptedTemporaryPath, outputPath);
    try {
      fs.rmSync(encryptedTemporaryPath, { force: true });
      encryptedTemporaryPath = undefined;
    } catch {
      // The final hard link is already durable publication; finally retries encrypted-temp cleanup.
    }
    fsyncDirectory(outputDirectory);
    return { status: "completed", path: outputPath, bytes, sha256, quickCheck: "ok" };
  } finally {
    process.removeListener("SIGTERM", onSigterm);
    ageProcess?.kill("SIGTERM");
    if (encryptedTemporaryPath) removeBestEffort(encryptedTemporaryPath);
    if (temporaryDirectory) removeBestEffort(temporaryDirectory, true);
  }
}

function createSnapshot(databasePath: string, snapshotPath: string): void {
  const source = new Database(databasePath, { fileMustExist: true });
  const previousUmask = process.umask(0o077);
  try {
    source.prepare("VACUUM INTO ?").run(snapshotPath);
  } finally {
    process.umask(previousUmask);
    source.close();
  }
}

function verifySnapshot(snapshotPath: string): void {
  const snapshot = new Database(snapshotPath, { readonly: true, fileMustExist: true });
  try {
    const rows = snapshot.pragma("quick_check") as Array<{ quick_check: string }>;
    if (rows.length !== 1 || rows[0].quick_check !== "ok") throw new Error("snapshot check failed");
  } finally {
    snapshot.close();
  }
}

function encryptSnapshot(
  recipient: string,
  snapshotPath: string,
  encryptedPath: string,
  onChild: (child: ChildProcess) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("age", ["-r", recipient, "-o", encryptedPath, snapshotPath], {
      env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
      stdio: "ignore",
    });
    onChild(child);
    let settled = false;
    const fail = (): void => {
      if (settled) return;
      settled = true;
      reject(new Error("age failed"));
    };
    child.once("error", fail);
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else reject(new Error("age failed"));
    });
  });
}

function validateRecipient(recipient: string): void {
  if (!/^age1[0-9a-z]{10,}$/.test(recipient)) throw new Error("invalid recipient");
}

function requireDirectory(directory: string): void {
  if (!fs.statSync(directory).isDirectory()) throw new Error("directory unavailable");
}

function requireNewOutput(outputPath: string): void {
  try {
    fs.lstatSync(outputPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error("output exists");
}

function fsyncFile(file: string): void {
  const descriptor = fs.openSync(file, "r");
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function fsyncDirectory(directory: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, "r");
    fs.fsyncSync(descriptor);
  } catch {
    // Some filesystems do not support directory fsync; file fsync and atomic hard-link publication remain authoritative.
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // Publication has already succeeded; close failure must not report a false failed backup.
      }
    }
  }
}

function removeBestEffort(target: string, recursive = false): void {
  try {
    fs.rmSync(target, { recursive, force: true });
  } catch {
    // Cleanup failure must not replace the fixed public backup result with a filesystem error.
  }
}

function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  const descriptor = fs.openSync(file, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const length = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (length === 0) break;
      hash.update(buffer.subarray(0, length));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest("hex");
}
