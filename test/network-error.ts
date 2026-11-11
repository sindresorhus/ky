import test from 'ava';
import ky, {NetworkError, isNetworkError} from '../source/index.js';

test('a non-network stream error reaches beforeError unchanged', async t => {
	const cause = new Error('body failed');
	const hookErrors: Error[] = [];
	await t.throwsAsync(ky('https://example.com', {
		retry: 0,
		fetch: async () => new Response(new ReadableStream({
			start(controller) {
				controller.error(cause);
			},
		})),
		hooks: {
			beforeError: [({error}) => {
				hookErrors.push(error);
				return error;
			}],
		},
	}).text(), {is: cause});

	t.deepEqual(hookErrors, [cause]);
});

test('NetworkError refers to the failed outgoing request', async t => {
	const requests: Request[] = [];
	const cause = new TypeError('fetch failed');
	const error = await t.throwsAsync(ky('https://example.com', {
		retry: {limit: 1, delay: () => 0},
		async fetch(request) {
			requests.push(request);
			request.headers.set('x-attempt', String(requests.length));
			throw cause;
		},
	}), {instanceOf: NetworkError});

	t.is(requests.length, 2);
	t.is(error.request, requests.at(-1));
	t.is(error.request.headers.get('x-attempt'), '2');
	t.is(error.cause, cause);
});

test('beforeRetry sees the failed outgoing request while retaining its retry request', async t => {
	let failedRequest: Request | undefined;
	let hookCalls = 0;
	const result = await ky('https://example.com', {
		retry: {limit: 1, delay: () => 0},
		async fetch(request) {
			if (!failedRequest) {
				failedRequest = request;
				request.headers.set('x-attempt', 'failed');
				throw new TypeError('fetch failed');
			}

			t.is(request.headers.get('x-retry'), 'yes');
			return new Response('ok');
		},
		hooks: {
			beforeRetry: [({error, request}) => {
				hookCalls++;
				t.true(isNetworkError(error));
				if (isNetworkError(error)) {
					t.is(error.request, failedRequest);
					t.is(error.request.headers.get('x-attempt'), 'failed');
					t.not(error.request, request);
				}

				request.headers.set('x-retry', 'yes');
			}],
		},
	}).text();

	t.is(result, 'ok');
	t.is(hookCalls, 1);
});

test('NetworkError preserves optional causes', t => {
	const request = new Request('https://example.com');

	for (const cause of [undefined, new Error('Connection lost')]) {
		const error = new NetworkError(request, {cause});
		t.is(error.cause, cause);
		t.is(error.request, request);
		t.is(error.name, 'NetworkError');
		t.is(error.message, 'Request failed due to a network error: GET https://example.com/');
		t.true(isNetworkError(error));
	}

	t.is(new NetworkError(request).cause, undefined);
});
