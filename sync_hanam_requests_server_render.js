const path = require('path');
const { spawnSync, spawn } = require('child_process');
const express = require('express');
const dotenv = require('dotenv');

dotenv.config();

const PORT = Number(process.env.PORT ?? process.env.NOTION_SYNC_SERVER_PORT ?? 3000);
const SYNC_SCRIPT = path.resolve(__dirname, 'sync_hanam_requests_to_notion.js');

const FALLBACK_CENTERS = [
  '코콤남부광역센터',
  '코콤화성센터',
  '코콤하남센터',
  '코콤목포센터',
  '코콤진주센터',
];

function escapeHtml(value) {
  if (!value) return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeCenter(value) {
  return value ? value.toString().trim().toLowerCase() : '';
}

function readCentersFromSyncScript() {
  try {
    const result = spawnSync('node', [SYNC_SCRIPT, '--list-centers'], {
      encoding: 'utf8',
      env: process.env,
    });
    if (result.error) {
      console.warn('Failed to list centers via sync script:', result.error);
      return [];
    }
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).trim())
      .filter(Boolean);
  } catch (error) {
    console.warn('Failed to read centers:', error.message);
    return [];
  }
}

const centers = Array.from(
  new Set([...readCentersFromSyncScript(), ...FALLBACK_CENTERS]),
).sort((a, b) => a.localeCompare(b, 'ko'));

function renderPage({ message = '', logs = '' } = {}) {
  const defaultStart = '2025-10-01';
  const defaultEnd = '2025-10-31';
  const messageHtml = message ? `<div class="message">${escapeHtml(message)}</div>` : '';
  const logsHtml = logs
    ? `<h2>실행 로그</h2><pre class="logs">${escapeHtml(logs)}</pre>`
    : '';

  const centerOptions = centers
    .map((center) => {
      const selectedAttr = center === '코콤하남센터' ? ' selected' : '';
      return `<option value="${escapeHtml(center)}"${selectedAttr}>${escapeHtml(center)}</option>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <title>노션 접수건 조회</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 40px; background:#f8f9fb; color:#222; }
    h1 { margin-bottom: 0.5rem; }
    form { background:#fff; padding: 24px; border-radius: 12px; box-shadow:0 8px 24px rgba(15,23,42,0.1); max-width:480px; }
    label { display:block; font-weight:600; margin-bottom:6px; }
    select, input[type="date"] { width:100%; padding:10px 12px; border:1px solid #cbd5f5; border-radius:8px; margin-bottom:16px; font-size:15px; transition: border-color 0.2s ease; }
    select:focus, input[type="date"]:focus { outline:none; border-color:#6366f1; box-shadow:0 0 0 3px rgba(99,102,241,0.2); }
    button { width:100%; padding:12px 16px; font-size:16px; font-weight:600; color:#fff; background:linear-gradient(120deg,#6366f1,#8b5cf6); border:none; border-radius:8px; cursor:pointer; transition: transform 0.12s ease, box-shadow 0.12s ease; }
    button:hover { transform: translateY(-1px); box-shadow:0 12px 20px rgba(99,102,241,0.25); }
    button:active { transform: translateY(1px); }
    .message { margin: 20px 0; padding: 14px 18px; border-radius: 8px; background: #fef3c7; color: #92400e; font-size: 14px; }
    .logs { background:#0f172a; color:#e2e8f0; padding:18px; border-radius:12px; white-space:pre-wrap; line-height:1.5; max-height:360px; overflow:auto; }
    .footer { margin-top:24px; font-size:13px; color:#475569; }
  </style>
</head>
<body>
  <h1>노션 접수건 조회</h1>
  <p>센터와 기간을 선택하고 <strong>조회</strong> 버튼을 누르면 PostgreSQL에서 데이터를 읽어 Notion DB로 동기화합니다.</p>
  ${messageHtml}
  <form method="post" action="/sync">
    <label for="center">센터 선택</label>
    <select id="center" name="center" required>
      ${centerOptions}
    </select>

    <label for="start">시작 날짜</label>
    <input type="date" id="start" name="start" value="${defaultStart}" required />

    <label for="end">종료 날짜</label>
    <input type="date" id="end" name="end" value="${defaultEnd}" required />

    <button type="submit">조회</button>
  </form>
  ${logsHtml}
  <div class="footer">
    * Notion에 연동된 Integration 토큰과 Database ID는 환경 변수로 설정되어 있어야 합니다.<br/>
    * 실행 결과는 위 로그에 출력되며, 오류가 있을 경우 메시지를 확인하세요.
  </div>
</body>
</html>`;
}

function runSync({ center, start, end }) {
  return new Promise((resolve) => {
    const args = [SYNC_SCRIPT, '--center', center, '--start', start, '--end', end];
    const child = spawn('node', args, {
      env: process.env,
      cwd: process.cwd(),
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

const app = express();
app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => {
  res.send(renderPage());
});

app.post('/sync', async (req, res) => {
  const center = req.body.center;
  const start = req.body.start;
  const end = req.body.end;

  if (!center || !start || !end) {
    res.status(400).send(
      renderPage({
        message: '센터, 시작 날짜, 종료 날짜를 모두 입력해 주세요.',
      }),
    );
    return;
  }

  if (start > end) {
    res.status(400).send(
      renderPage({
        message: '시작 날짜가 종료 날짜보다 늦을 수 없습니다.',
      }),
    );
    return;
  }

  const result = await runSync({ center, start, end });
  const logs = `${result.stdout}\n${result.stderr}`.trim();
  const message =
    result.code === 0
      ? `${start} ~ ${end} 기간의 "${center}" 데이터를 노션으로 동기화했습니다.`
      : `오류가 발생했습니다 (종료 코드 ${result.code}). 로그를 확인하세요.`;

  res.send(renderPage({ message, logs }));
});

module.exports = app;
