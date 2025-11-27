#!/usr/bin/env node

// - Uses Octokit
// - Accepts a positional `{filepath}` argument
// - Reads repo from env: `REPO` or `GITHUB_REPOSITORY`
// - Keeps "last definition wins" behavior for duplicate names

import { Octokit } from "octokit";
import fs from "node:fs/promises";
import process from "node:process";

function printUsageAndExit() {
  console.error(
    "Usage: node .github/scripts/deploy_labels.js <filepath>\n" +
      "  - repo is taken from env: REPO or GITHUB_REPOSITORY"
  );
  process.exit(2);
}

function parseFilepath(argv) {
  let filepath;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") printUsageAndExit();
    if (a === "--filepath" || a === "-f") {
      filepath = argv[++i];
    } else if (!a.startsWith("-")) {
      filepath = a; // positional
    }
  }
  return filepath;
}

function stripJsoncComments(input) {
  // - Removes /* ... */ blocks
  // - Removes // line comments
  // - Removes # line comments
  return input
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[ \t])\/\/[^\n\r]*/gm, "$1")
    .replace(/(^|[ \t])#[^\n\r]*/gm, "$1");
}

function normalizeColor(color) {
  if (!color) return undefined;
  const c = String(color).trim();
  return c.startsWith("#") ? c.slice(1) : c;
}

function previewFirstLines(text, lines = 80) {
  return text
    .split(/\r?\n/)
    .slice(0, lines)
    .join("\n");
}

async function main() {
  const filepath = parseFilepath(process.argv.slice(2)) || ".github/labels.jsonc";

  const repo = process.env.REPO || process.env.GITHUB_REPOSITORY;
  if (!repo) {
    console.error(
      "Error: repo not set. Please set REPO or GITHUB_REPOSITORY environment variable."
    );
    printUsageAndExit();
  }
  if (!repo.includes("/")) {
    console.error("Error: --repo must be in 'owner/repo' format.");
    console.error("Hint: e.g., export REPO=owner/name");
    process.exit(2);
  }
  const [owner, repository] = repo.split("/", 2);

  let raw;
  try {
    raw = await fs.readFile(filepath, "utf8");
  } catch (e) {
    console.error(`Error: cannot read file: ${filepath}`);
    console.error(String(e?.message || e));
    process.exit(1);
  }

  const cleaned = stripJsoncComments(raw);

  let labels;
  try {
    labels = JSON.parse(cleaned);
  } catch (e) {
    console.error("Error: Invalid JSON after comment removal");
    console.error("---- cleaned preview ----");
    console.error(previewFirstLines(cleaned));
    process.exit(1);
  }

  if (!Array.isArray(labels)) {
    console.error("Error: labels file must contain a JSON array of label objects.");
    process.exit(1);
  }

  // Last definition wins, preserve order by last occurrence (reverse -> unique -> reverse)
  const byName = new Map();
  for (let i = labels.length - 1; i >= 0; i--) {
    const item = labels[i] || {};
    const name = (item.name || "").trim();
    if (!name) continue;
    if (!byName.has(name)) byName.set(name, item);
  }
  const finalLabels = Array.from(byName.values()).reverse();

  const token =
    process.env.GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_PAT;
  if (!token) {
    console.error(
      "Error: GITHUB_TOKEN (or GH_TOKEN/GITHUB_PAT) must be set for authentication."
    );
    process.exit(1);
  }

  const octokit = new Octokit({ auth: token });

  for (const label of finalLabels) {
    const name = (label?.name || "").trim();
    if (!name) {
      console.error("Skip: missing .name");
      continue;
    }
    const color = normalizeColor(label.color);
    const description = label.description?.trim() || undefined;

    try {
      await octokit.rest.issues.createLabel({
        owner,
        repo: repository,
        name,
        ...(color ? { color } : {}),
        ...(description ? { description } : {}),
      });
      console.log(`created: ${name}`);
    } catch (err) {
      // If already exists or creation failed, try update/edit
      try {
        await octokit.rest.issues.updateLabel({
          owner,
          repo: repository,
          name, // existing name
          ...(color ? { color } : {}),
          ...(description ? { description } : {}),
        });
        console.log(`updated: ${name}`);
      } catch (err2) {
        console.error(`failed: ${name}`);
        console.error(String(err2?.message || err2));
        process.exitCode = 1; // continue processing other labels
      }
    }
  }
}

main().catch((e) => {
  console.error(String(e?.message || e));
  process.exit(1);
});
