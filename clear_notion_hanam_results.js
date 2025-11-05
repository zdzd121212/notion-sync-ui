#!/usr/bin/env node
'use strict';

const { Client } = require('@notionhq/client');
const dotenv = require('dotenv');

dotenv.config();

const notionToken = process.env.NOTION_TOKEN;
const databaseId = process.env.NOTION_DATABASE_ID;

if (!notionToken) {
  console.error('NOTION_TOKEN이 설정되어 있지 않습니다.');
  process.exit(1);
}

if (!databaseId) {
  console.error('NOTION_DATABASE_ID가 설정되어 있지 않습니다.');
  process.exit(1);
}

const notion = new Client({ auth: notionToken });

async function clearDatabase() {
  let cursor;
  let total = 0;

  do {
    const response = await notion.databases.query({
      database_id: databaseId,
      page_size: 100,
      start_cursor: cursor,
    });

    for (const page of response.results) {
      if (page.archived) continue;
      await notion.pages.update({ page_id: page.id, archived: true });
      total += 1;
    }

    cursor = response.has_more ? response.next_cursor : undefined;
  } while (cursor);

  return total;
}

clearDatabase()
  .then((count) => {
    console.log(`총 ${count}개의 페이지를 아카이브했습니다.`);
  })
  .catch((error) => {
    console.error('노션 페이지 정리 중 오류가 발생했습니다:', error.body ?? error);
    process.exit(1);
  });

