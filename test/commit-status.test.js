const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { promisify } = require('node:util');

const run = promisify(execFile);
const context = 'deploy/staging';
const success = { context, state: 'success' };
const failure = { context, state: 'failure' };
const pending = { context, state: 'pending' };
const other = { context: 'ci/other', state: 'success' };

async function check(t, attempts, requests, exitCode, expected = 'success') {
    const seen = [];
    let attempt = -1;
    const server = createServer((req, res) => {
        const url = new URL(req.url, baseUrl);
        const page = Number(url.searchParams.get('page') || 1);
        seen.push(page);
        if (page === 1) attempt++;
        const pages = attempts[attempt] || [];
        const data = pages[page - 1];
        res.setHeader('Content-Type', 'application/json');
        if (page < pages.length) {
            url.searchParams.set('page', page + 1);
            res.setHeader('Link', `<${url}>; rel="next"`);
        }
        if (typeof data === 'number') {
            res.statusCode = data;
            res.end(JSON.stringify({ message: `API error ${data}` }));
        } else {
            res.end(JSON.stringify(data || []));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const result = await run(process.execPath, [require.resolve('../index.js')], {
        env: {
            GITHUB_API_URL: baseUrl,
            INPUT_REPOSITORY: 'example/demo',
            INPUT_SHA: 'a'.repeat(40),
            INPUT_STATUS: context,
            INPUT_EXPECTED_STATE: expected,
            INPUT_TOKEN: 'fixture',
            'INPUT_CHECK-RETRY-COUNT': String(attempts.length - 1),
            'INPUT_CHECK-RETRY-INTERVAL': '0',
        },
    }).catch(error => error);
    assert.equal(result.code ?? 0, exitCode, result.stderr);
    assert.deepEqual(seen, requests);
    return result;
}

test('finds the requested context past 100 newer updates', async t => {
    await check(t, [[Array(100).fill(other), [success]]], [1, 2], 0);
});

test('does not request another page after success on the first page', async t => {
    await check(t, [[[success], [failure]]], [1], 0);
});

test('stops at the first matching context even when its state differs', async t => {
    await check(t, [[[other], [failure], [success]]], [1, 2], 1);
});

test('stops on the first page when the requested state is failure', async t => {
    await check(t, [[[failure], [success]]], [1], 0, 'failure');
});

test('starts a new poll at page one after a pending status', async t => {
    await check(t, [[[other], [pending], [success]], [[success]]], [1, 2, 1], 0);
});

test('counts retries per poll when the context is missing', async t => {
    await check(t, [[[other], [other]], [[other], [other]]], [1, 2, 1, 2], 1);
});

test('finds a new status after a poll with no matching context', async t => {
    await check(t, [[[other], [other]], [[success]]], [1, 2, 1], 0);
});

for (const status of [403, 409, 500]) {
    test(`propagates HTTP ${status} on the first page without retrying`, async t => {
        const result = await check(t, [[status], [[success]]], [1], 1);
        assert.match(result.stderr, new RegExp(`API error ${status}`));
    });

    test(`propagates HTTP ${status} on a later page without retrying`, async t => {
        const result = await check(t, [[[other], status], [[success]]], [1, 2], 1);
        assert.match(result.stderr, new RegExp(`API error ${status}`));
    });
}
