#!/usr/bin/env node
'use strict';

/**
 * Hanam Center request exporter
 *
 * Usage:
 *   node sync_hanam_requests_to_notion.js --center hanam --start 2025-01-01 --end 2025-10-31
 *   node sync_hanam_requests_to_notion.js --list-centers
 *
 * Environment variables (can be set in .env as well):
 *   NOTION_TOKEN             - Required. Notion integration token.
 *   NOTION_DATABASE_ID       - Optional. Defaults to KOCOOM 남부광역센터 DB id.
 *   PGHOST / PGPORT / PGDATABASE / PGUSER / PGPASSWORD - Optional. Defaults to local svc_ops DB.
 *
 * The script reads records from the hanam_service_requests table and upserts them into the
 * specified Notion database.
 */

const { Client } = require('@notionhq/client');
const { Pool } = require('pg');
const dotenv = require('dotenv');

dotenv.config();

const DEFAULT_DATABASE_ID = process.env.NOTION_DATABASE_ID;

const resolvePropertyName = (envKey, fallback) => {
  const value = process.env[envKey];
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return fallback;
};

const NOTION_PROPERTY_NAMES = {
  branch: resolvePropertyName('NOTION_PROP_BRANCH', '\ub2f4\ub2f9\uc9c0\uc810'),
  receiptNo: resolvePropertyName('NOTION_PROP_RECEIPT_NO', '\uc811\uc218\ubc88\ud638'),
  receiptDate: resolvePropertyName('NOTION_PROP_RECEIPT_DATE', '\uc811\uc218\uc77c\uc2dc'),
  processingNo: resolvePropertyName('NOTION_PROP_PROCESSING_NO', '\ucc98\ub9ac\ubc88\ud638'),
  processingStaff: resolvePropertyName('NOTION_PROP_PROCESSING_STAFF', '\ucc98\ub9ac\uc0ac\uc6d0'),
  costApplied: resolvePropertyName('NOTION_PROP_COST_APPLIED', '\uc694\uae08\uc801\uc6a9'),
  chargeAmount: resolvePropertyName('NOTION_PROP_CHARGE', '\uc9d5\uad6c\uae08\uc561'),
  processingDate: resolvePropertyName('NOTION_PROP_PROCESSING_DATE', '\ucc98\ub9ac\uc77c'),
  details: resolvePropertyName('NOTION_PROP_DETAILS', '\ucc98\ub9ac\ub0b4\uc6a9'),
  engineerOpinion: resolvePropertyName('NOTION_PROP_ENGINEER_OPINION', '\uae30\uc0ac\uc758\uacac'),
  customerName: resolvePropertyName('NOTION_PROP_CUSTOMER', '\uace0\uac1d\uba85'),
  callerNumber: resolvePropertyName('NOTION_PROP_CALLER', '\ubc1c\uc2e0\ubc88\ud638'),
  contactPrimary: resolvePropertyName('NOTION_PROP_CONTACT', '\uc5f0\ub77d\ucc98'),
  address: resolvePropertyName('NOTION_PROP_ADDRESS', '\uc8fc\uc18c'),
  modelName: resolvePropertyName('NOTION_PROP_MODEL', '\ubaa8\ub378'),
};

const RATE_LIMIT_DELAY_MS = Number(process.env.NOTION_REQUEST_DELAY_MS ?? 350);

function parseArgs(argv = process.argv.slice(2)) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      i += 1;
    }
  }
  return parsed;
}

function normalize(value) {
  return value?.toString().toLowerCase().replace(/\s+/g, '') ?? '';
}

const aliasPairs = [
  ['hanam', '코콤하남센터'],
  ['하남', '코콤하남센터'],
  ['하남센터', '코콤하남센터'],
  ['남부', '코콤남부광역센터'],
  ['남부광역센터', '코콤남부광역센터'],
  ['nambu', '코콤남부광역센터'],
  ['화성', '코콤화성센터'],
  ['화성센터', '코콤화성센터'],
  ['hwaseong', '코콤화성센터'],
  ['목포', '코콤목포센터'],
  ['목포센터', '코콤목포센터'],
  ['mokpo', '코콤목포센터'],
  ['진주', '코콤진주센터'],
  ['진주센터', '코콤진주센터'],
  ['jinju', '코콤진주센터'],
  ['코콤남부광역센터', '코콤남부광역센터'],
  ['코콤화성센터', '코콤화성센터'],
  ['코콤하남센터', '코콤하남센터'],
  ['코콤목포센터', '코콤목포센터'],
  ['코콤진주센터', '코콤진주센터'],
];

const aliasMap = new Map(aliasPairs.map(([alias, target]) => [normalize(alias), target]));

function parseDateInput(input, fallback) {
  if (!input) return fallback;
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date value: ${input}`);
  }
  return parsed;
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

async function listAvailableCenters(pool) {
  const { rows } = await pool.query(
    'SELECT DISTINCT branch FROM hanam_service_requests WHERE branch IS NOT NULL ORDER BY branch',
  );
  return rows.map((row) => row.branch);
}

function resolveRequestedCenters(requested, available) {
  const availableNormalized = new Map(
    available.map((center) => [normalize(center), center]),
  );
  const defaultCenter = aliasMap.get(normalize('코콤하남센터')) ?? '코콤하남센터';

  if (!requested || requested.length === 0) {
    const fallback = availableNormalized.get(normalize(defaultCenter)) ?? defaultCenter;
    return { resolved: [fallback], warnings: [] };
  }

  if (requested.some((value) => normalize(value) === 'all')) {
    const union = new Set([
      ...available,
      ...aliasMap.values(),
    ]);
    return { resolved: Array.from(union), warnings: [] };
  }

  const resolved = new Set();
  const warnings = [];

  requested.forEach((valueRaw) => {
    if (!valueRaw) return;
    const value = valueRaw.trim();
    const normalized = normalize(value);
    const aliasTarget = aliasMap.get(normalized) ?? value;
    const finalTarget = availableNormalized.get(normalize(aliasTarget)) ?? aliasTarget;
    if (!finalTarget) {
      warnings.push(value);
      return;
    }

    resolved.add(finalTarget);
  });

  if (resolved.size === 0) {
    return { resolved: [], warnings: warnings.length ? warnings : requested };
  }

  return { resolved: Array.from(resolved), warnings };
}

async function fetchRequests(pool, centers, startDate, endDate, limit) {
  const params = [
    centers,
    formatDate(startDate),
    formatDate(endDate),
    limit && Number.isInteger(limit) && limit > 0 ? limit : null,
  ];

  const sql = `
    SELECT
      receipt_no   AS "receiptNo",
      receipt_date AS "receiptDate",
      receipt_date_raw AS "receiptDateRaw",
      processing_no AS "processingNo",
      receipt_category AS "receiptCategory",
      customer_name AS "customerName",
      contact_primary AS "contactPrimary",
      address,
      model_code AS "modelCode",
      model_name AS "modelName",
      branch,
      engineer,
      engineer_phone AS "engineerPhone",
      engineer_opinion AS "engineerOpinion",
      details,
      cost_applied AS "costApplied",
      claim_amount AS "claimAmount",
      charge_amount AS "chargeAmount",
      raw_payload AS "rawPayload",
      fetched_at AS "fetchedAt"
    FROM hanam_service_requests
    WHERE branch = ANY($1)
      AND COALESCE(
            receipt_date,
            CASE
              WHEN receipt_date_raw ~ '^[0-9]{2}/[0-9]{2}/[0-9]{2}$'
                THEN to_date(receipt_date_raw, 'YY/MM/DD')
              ELSE NULL
            END
          ) BETWEEN $2::date AND $3::date
    ORDER BY
      COALESCE(
        receipt_date,
        CASE
          WHEN receipt_date_raw ~ '^[0-9]{2}/[0-9]{2}/[0-9]{2}$'
            THEN to_date(receipt_date_raw, 'YY/MM/DD')
          ELSE NULL
        END
      ),
      receipt_no
    ${params[3] ? 'LIMIT $4' : ''}
  `;

  const { rows } = await pool.query(sql, params.filter((value) => value !== null));
  return rows;
}

function asRichText(value) {
  if (!value) return { rich_text: [] };
  const text = value.toString().slice(0, 1900); // Notion limit safeguard.
  return {
    rich_text: [
      {
        text: {
          content: text,
        },
      },
    ],
  };
}

function asNumber(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return { number: null };
  }
  return { number: Number(value) };
}

function getRawPayloadValue(rawPayload, key) {
  if (!rawPayload) return null;
  if (typeof rawPayload === 'string') {
    try {
      const parsed = JSON.parse(rawPayload);
      return Object.prototype.hasOwnProperty.call(parsed, key) ? parsed[key] : null;
    } catch (error) {
      return null;
    }
  }
  if (typeof rawPayload === 'object' && rawPayload !== null) {
    return Object.prototype.hasOwnProperty.call(rawPayload, key) ? rawPayload[key] : null;
  }
  return null;
}

function parseShortDate(value) {
  if (!value || typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{2})$/);
  if (!match) return null;
  const [, yy, mm, dd] = match;
  const yearNum = Number(yy);
  if (Number.isNaN(yearNum)) return null;
  const fullYear = yearNum >= 70 ? 1900 + yearNum : 2000 + yearNum;
  const month = mm.padStart(2, '0');
  const day = dd.padStart(2, '0');
  return `${fullYear.toString().padStart(4, '0')}-${month}-${day}`;
}

function asDateTime(value) {
  if (!value) return { date: null };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return { date: null };
  }
  return { date: { start: parsed.toISOString() } };
}

function buildProperties(record) {
  const properties = {};

  const processingStaff = getRawPayloadValue(record.rawPayload, '\ucc98\ub9ac\uc0ac\uc6d0');
  const processingDateRaw = getRawPayloadValue(record.rawPayload, '\ucc98\ub9ac\uc77c');
  const processingDate = parseShortDate(processingDateRaw);
  const callerNumber = getRawPayloadValue(record.rawPayload, '\ubc1c\uc2e0\ubc88\ud638');
  const receiptDateValue = record.receiptDate || parseShortDate(record.receiptDateRaw);

  if (NOTION_PROPERTY_NAMES.branch) {
    properties[NOTION_PROPERTY_NAMES.branch] = asRichText(record.branch);
  }

  if (NOTION_PROPERTY_NAMES.receiptNo) {
    properties[NOTION_PROPERTY_NAMES.receiptNo] = {
      title: [
        {
          text: {
            content: record.receiptNo,
          },
        },
      ],
    };
  }

  if (NOTION_PROPERTY_NAMES.receiptDate) {
    properties[NOTION_PROPERTY_NAMES.receiptDate] = receiptDateValue
      ? { date: { start: receiptDateValue } }
      : { date: null };
  }

  if (NOTION_PROPERTY_NAMES.processingNo) {
    properties[NOTION_PROPERTY_NAMES.processingNo] = asRichText(record.processingNo);
  }

  if (NOTION_PROPERTY_NAMES.processingStaff) {
    properties[NOTION_PROPERTY_NAMES.processingStaff] = asRichText(processingStaff);
  }

  if (NOTION_PROPERTY_NAMES.costApplied) {
    properties[NOTION_PROPERTY_NAMES.costApplied] = asRichText(record.costApplied);
  }

  if (NOTION_PROPERTY_NAMES.chargeAmount) {
    properties[NOTION_PROPERTY_NAMES.chargeAmount] = asNumber(record.chargeAmount);
  }

  if (NOTION_PROPERTY_NAMES.processingDate) {
    properties[NOTION_PROPERTY_NAMES.processingDate] = processingDate
      ? { date: { start: processingDate } }
      : { date: null };
  }

  if (NOTION_PROPERTY_NAMES.details) {
    properties[NOTION_PROPERTY_NAMES.details] = asRichText(record.details);
  }

  if (NOTION_PROPERTY_NAMES.engineerOpinion) {
    properties[NOTION_PROPERTY_NAMES.engineerOpinion] = asRichText(record.engineerOpinion);
  }

  if (NOTION_PROPERTY_NAMES.customerName) {
    properties[NOTION_PROPERTY_NAMES.customerName] = asRichText(record.customerName);
  }

  if (NOTION_PROPERTY_NAMES.callerNumber) {
    properties[NOTION_PROPERTY_NAMES.callerNumber] = asRichText(callerNumber);
  }

  if (NOTION_PROPERTY_NAMES.contactPrimary) {
    properties[NOTION_PROPERTY_NAMES.contactPrimary] = asRichText(record.contactPrimary);
  }

  if (NOTION_PROPERTY_NAMES.address) {
    properties[NOTION_PROPERTY_NAMES.address] = asRichText(record.address);
  }

  if (NOTION_PROPERTY_NAMES.modelName) {
    properties[NOTION_PROPERTY_NAMES.modelName] = asRichText(record.modelName);
  }

  return properties;
}

async function findExistingPage(notion, databaseId, receiptNo) {
  const response = await notion.databases.query({
    database_id: databaseId,
    filter: {
      property: NOTION_PROPERTY_NAMES.receiptNo,
      title: {
        equals: receiptNo,
      },
    },
    page_size: 1,
  });
  return response.results[0];
}

async function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function upsertRecord(notion, databaseId, record) {
  const properties = buildProperties(record);
  const existing = await findExistingPage(notion, databaseId, record.receiptNo);

  if (existing) {
    await notion.pages.update({
      page_id: existing.id,
      properties,
    });
    return { action: 'updated', pageId: existing.id };
  }

  const response = await notion.pages.create({
    parent: { database_id: databaseId },
    properties,
  });
  return { action: 'created', pageId: response.id };
}

async function main() {
  const args = parseArgs();

  if (args.help || args.h) {
    console.log(
      [
        'Usage:',
        '  node sync_hanam_requests_to_notion.js --center hanam --start 2025-01-01 --end 2025-10-31',
        '  node sync_hanam_requests_to_notion.js --list-centers',
        '',
        'Flags:',
        '  --center <value>       Center alias or name (comma separated for multiple). Use "all" for every center.',
        '  --start <YYYY-MM-DD>   Start date (inclusive). Defaults to first day of current month.',
        '  --end <YYYY-MM-DD>     End date (inclusive). Defaults to today.',
        '  --limit <number>       Optional limit for debugging.',
        '  --list-centers         Show distinct centers stored in the database.',
        '  --help                 Show this help message.',
      ].join('\n'),
    );
    process.exit(0);
  }

  const pgHost = process.env.PGHOST ?? 'localhost';
  const pgPort = Number.isNaN(Number(process.env.PGPORT))
    ? 5432
    : Number(process.env.PGPORT ?? 5432);
  const pgDatabase = process.env.PGDATABASE ?? 'svc_ops';
  const pgUser = process.env.PGUSER ?? 'postgres';
  const pgPassword =
    process.env.PGPASSWORD && typeof process.env.PGPASSWORD === 'string' && process.env.PGPASSWORD.length > 0
      ? process.env.PGPASSWORD
      : '!Kokocom0222';

  const pool = new Pool({
    host: pgHost,
    port: pgPort,
    database: pgDatabase,
    user: pgUser,
    password: pgPassword,
    ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const availableCenters = await listAvailableCenters(pool);
    if (!availableCenters.length) {
      console.error('No centers were found in hanam_service_requests. Nothing to export.');
      process.exit(1);
    }

    if (args['list-centers']) {
      console.log('Available centers:');
      availableCenters.forEach((center) => console.log(`- ${center}`));
      process.exit(0);
    }

    const notionToken = process.env.NOTION_TOKEN;
    if (!notionToken) {
      console.error('Missing NOTION_TOKEN environment variable. Please set it before running.');
      process.exit(1);
    }

    const databaseId = DEFAULT_DATABASE_ID;

    if (!databaseId) {
      console.error('Missing NOTION_DATABASE_ID environment variable. Please set it before running.');
      process.exit(1);
    }

    const centerArg = args.center ? args.center.split(',') : null;
    const { resolved, warnings } = (() => {
      const result = resolveRequestedCenters(centerArg, availableCenters);
      if (Array.isArray(result)) {
        return { resolved: result, warnings: [] };
      }
      return result;
    })();

    if (!resolved || !resolved.length) {
      console.error(
        'No matching centers found. Use --list-centers to see available options in the database.',
      );
      process.exit(1);
    }

    if (warnings?.length) {
      console.warn(
        `Warning: Unable to match the following centers -> ${warnings
          .map((value) => `"${value}"`)
          .join(', ')}`,
      );
    }

    const today = new Date();
    const defaultStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const startDate = parseDateInput(args.start, defaultStart);
    const endDate = parseDateInput(args.end, today);

    if (startDate > endDate) {
      console.error('Start date must be earlier than or equal to end date.');
      process.exit(1);
    }

    console.log(
      `Querying DB for centers: ${resolved.join(', ')} between ${formatDate(
        startDate,
      )} ~ ${formatDate(endDate)}...`,
    );

    const limit = args.limit ? Number(args.limit) : null;
    const records = await fetchRequests(pool, resolved, startDate, endDate, limit);

    if (!records.length) {
      console.log('No records found for the requested parameters. Nothing to sync.');
      process.exit(0);
    }

    console.log(`Preparing to sync ${records.length} record(s) to Notion...`);

    const notion = new Client({ auth: notionToken });
    const summary = { created: 0, updated: 0, failed: 0 };

    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      const progressLabel = `[${index + 1}/${records.length}] ${record.receiptNo}`;
      try {
        const result = await upsertRecord(notion, databaseId, record);
        if (result.action === 'created') {
          summary.created += 1;
          console.log(`${progressLabel} -> created (${result.pageId})`);
        } else {
          summary.updated += 1;
          console.log(`${progressLabel} -> updated (${result.pageId})`);
        }
      } catch (error) {
        summary.failed += 1;
        const errorMessage = error?.body?.message ?? error.message ?? 'Unknown error';
        console.error(`${progressLabel} -> failed: ${errorMessage}`);
      }

      if (index < records.length - 1 && RATE_LIMIT_DELAY_MS > 0) {
        await delay(RATE_LIMIT_DELAY_MS);
      }
    }

    console.log('\n=== Sync complete ===');
    console.log(`Created: ${summary.created}`);
    console.log(`Updated: ${summary.updated}`);
    console.log(`Failed: ${summary.failed}`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Unexpected failure:', error);
  process.exit(1);
});
