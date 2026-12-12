#!/usr/bin/env bun
/** Re-evaluate the shipped tree rather than trusting manifest activation claims. */
import { runCoverage } from "./handler";
process.exitCode = runCoverage();
