#!/usr/bin/env node
'use strict';

const { Client } = require('@notionhq/client');
const dotenv = require('dotenv');

dotenv.config();

const notionToken = process.env.NOTION_TOKEN;
const targetId = process.env.NOTION_DATABASE_ID;

const notion = new Client({ auth: notionToken });

async function main() {
  if (!notionToken) {
    console.error('NOTION_TOKEN이 설정되지 않았습니다. .env 파일을 확인하세요.');
    process.exit(1);
  }

  if (!targetId) {
    console.error('NOTION_DATABASE_ID가 설정되지 않았습니다. .env 파일을 확인하세요.');
    process.exit(1);
  }

  const properties = {
    담당지점: { rich_text: {} },
    접수번호: { title: {} },
    접수일시: { date: {} },
    처리번호: { rich_text: {} },
    처리사원: { rich_text: {} },
    요금적용: { rich_text: {} },
    징구금액: { number: { format: 'number' } },
    처리일: { date: {} },
    처리내용: { rich_text: {} },
    기사의견: { rich_text: {} },
    고객명: { rich_text: {} },
    발신번호: { rich_text: {} },
    연락처: { rich_text: {} },
    주소: { rich_text: {} },
    모델: { rich_text: {} },
  };

  try {
    console.log('기존 데이터베이스를 조회합니다...');
    await notion.databases.retrieve({ database_id: targetId });
    console.log('기존 데이터베이스가 확인되었습니다. 속성을 업데이트합니다...');
    await notion.databases.update({
      database_id: targetId,
      properties,
    });
    console.log('완료되었습니다. 노션에서 속성이 생성/갱신되었는지 확인하세요.');
    return;
  } catch (error) {
    if (error.code !== 'validation_error') {
      console.error('데이터베이스 조회 중 알 수 없는 오류가 발생했습니다:', error.body ?? error);
      process.exit(1);
    }
  }

  console.log('기존 데이터베이스가 아닌 페이지가 전달되었습니다. 새 데이터베이스를 생성합니다...');

  const created = await notion.databases.create({
    parent: { type: 'page_id', page_id: targetId },
    title: [
      {
        type: 'text',
        text: { content: '하남센터 접수건' },
      },
    ],
    properties,
  });

  console.log('새 데이터베이스가 생성되었습니다!');
  console.log('데이터베이스 ID:', created.id);
  console.log('`.env` 파일의 NOTION_DATABASE_ID 값을 위 ID로 업데이트한 뒤 다시 실행하세요.');
}

main().catch((error) => {
  console.error('데이터베이스 업데이트 중 오류가 발생했습니다:', error.body ?? error);
  process.exit(1);
});
