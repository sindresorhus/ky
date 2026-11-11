import {setImmediate} from 'node:timers/promises';
import test, {type ExecutionContext} from 'ava';
import {expectTypeOf} from 'expect-type';
import ky, {HTTPError, isHTTPError, TimeoutError} from '../source/index.js';
import {type Mutable} from '../source/utils/types.js';
import {createHttpTestServer} from './helpers/create-http-test-server.js';

function createFakeResponse({status, statusText}: {status?: number; statusText?: string}): Response {
	// Start with a realistic fetch Response.
	const response: Partial<Mutable<Response>> = {...new Response()};

	response.status = status;
	response.statusText = statusText;

	return response as Response;
}

for (const useCustomReason of [false, true]) {
	test(`aborting an HTTP error body preserves the abort reason (custom: ${useCustomReason})`, async t => {
		const server = await createHttpTestServer(t);
		const controller = new AbortController();
		const reason = useCustomReason ? new Error('Canceled by the user') : undefined;
		let hookError: Error | undefined;
		let hookCallCount = 0;
		let requestCount = 0;

		server.get('/', (_request, response) => {
			requestCount++;
			response.status(500).type('application/json');
			response.write('{"error":"');
		});

		const error = await t.throwsAsync(ky(server.url, {
			signal: controller.signal,
			retry: 0,
			hooks: {
				afterResponse: [() => {
					setTimeout(() => {
						controller.abort(reason);
					}, 0);
				}],
				beforeError: [({error}) => {
					hookError = error;
					hookCallCount++;
					return error;
				}],
			},
		}));

		t.is(error, controller.signal.reason);
		t.is(hookError, controller.signal.reason);
		t.is(hookCallCount, 1);
		t.is(requestCount, 1);
	});
}

test('HTTPError handles undefined response.statusText', t => {
	const status = 500;
	// @ts-expect-error missing options
	const error = new HTTPError(
		// This simulates the case where a browser Response object does
		// not define statusText, such as IE, Safari, etc.
		// See https://developer.mozilla.org/en-US/docs/Web/API/Response/statusText#Browser_compatibility
		createFakeResponse({statusText: undefined, status}),
		new Request('invalid:foo'),
	);

	t.is(error.message, 'Request failed with status code 500: GET invalid:foo');
});

test('HTTPError handles undefined response.status', t => {
	// @ts-expect-error missing options
	const error = new HTTPError(
		// This simulates a catastrophic case where some unexpected
		// response object was sent to HTTPError.
		createFakeResponse({statusText: undefined, status: undefined}),
		new Request('invalid:foo'),
	);

	t.is(error.message, 'Request failed with an unknown error: GET invalid:foo');
});

test('HTTPError handles a response.status of 0', t => {
	// @ts-expect-error missing options
	const error = new HTTPError(
		// Apparently, it's possible to get a response status of 0.
		createFakeResponse({statusText: undefined, status: 0}),
		new Request('invalid:foo'),
	);

	t.is(error.message, 'Request failed with status code 0: GET invalid:foo');
});

test('HTTPError provides response.json()', async t => {
	// @ts-expect-error missing options
	const error = new HTTPError<{foo: 'bar'}>(
		new Response(JSON.stringify({foo: 'bar'})),
		new Request('invalid:foo'),
	);

	expectTypeOf(error.data).toEqualTypeOf<{foo: 'bar'} | string | undefined>();

	const responseJson = await error.response.json();

	expectTypeOf(responseJson).toEqualTypeOf<{foo: 'bar'}>();

	t.true(error.response instanceof Response);
	t.deepEqual(responseJson, {foo: 'bar'});
});

test('HTTPError#data is populated with parsed JSON', async t => {
	const server = await createHttpTestServer(t);
	const body = {error: 'not found', code: 42};
	server.get('/', (_request, response) => {
		response.status(404).json(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url));
	t.deepEqual(error?.data, body);
});

test('HTTPError#data is populated with text for non-JSON', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(500).type('text/plain').send('Internal failure');
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.is(error?.data, 'Internal failure');
});

test('HTTPError#data is undefined for empty body', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(404).end();
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url));
	t.is(error?.data, undefined);
});

test('HTTPError#data is undefined when JSON parse fails', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(500).type('application/json').send('not json');
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.is(error?.data, undefined);
});

test('HTTPError#data respects parseJson option', async t => {
	const server = await createHttpTestServer(t);
	const body = {value: 1};
	server.get('/', (_request, response) => {
		response.status(400).json(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		parseJson(text) {
			const data = JSON.parse(text) as Record<string, unknown>;
			data.custom = true;
			return data;
		},
	}));
	t.deepEqual(error?.data, {value: 1, custom: true});
});

test('HTTPError#data parseJson receives context', async t => {
	const server = await createHttpTestServer(t);
	const body = {value: 1};
	server.get('/', (_request, response) => {
		response.status(400).json(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		parseJson(text, {request, response}) {
			t.true(request instanceof Request);
			t.true(response instanceof Response);
			t.is(response.status, 400);
			t.true(request.url.includes(server.url));
			const data = JSON.parse(text) as Record<string, unknown>;
			data.custom = true;
			return data;
		},
	}));
	t.deepEqual(error?.data, {value: 1, custom: true});
});

test('HTTPError#data async parseJson receives context', async t => {
	const server = await createHttpTestServer(t);
	const body = {value: 1};
	server.get('/', (_request, response) => {
		response.status(400).json(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		async parseJson(text, {request, response}) {
			t.true(request instanceof Request);
			t.true(response instanceof Response);
			t.is(response.status, 400);
			t.true(request.url.includes(server.url));
			await Promise.resolve();
			const data = JSON.parse(text) as Record<string, unknown>;
			data.custom = true;
			return data;
		},
	}));
	t.deepEqual(error?.data, {value: 1, custom: true});
});

test('HTTPError#data awaits async parseJson option', async t => {
	const server = await createHttpTestServer(t);
	const body = {value: 1};
	server.get('/', (_request, response) => {
		response.status(400).json(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		async parseJson(text) {
			await Promise.resolve();
			const data = JSON.parse(text) as Record<string, unknown>;
			data.custom = true;
			return data;
		},
	}));
	t.deepEqual(error?.data, {value: 1, custom: true});
});

test('HTTPError#data is undefined when async parseJson rejects', async t => {
	const server = await createHttpTestServer(t);
	const body = {value: 1};
	server.get('/', (_request, response) => {
		response.status(400).json(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		async parseJson() {
			throw new Error('custom parse failure');
		},
	}));
	t.true(error instanceof HTTPError);
	t.is(error?.data, undefined);
});

test('HTTPError#data does not hang when async parseJson never resolves', async t => {
	const customFetch: typeof fetch = async () => new Response('{"error":"parse-timeout"}', {
		status: 500,
		headers: {'content-type': 'application/json'},
	});

	const {promise: neverSettles} = Promise.withResolvers<never>();

	const start = Date.now();
	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
		timeout: 500,
		parseJson: async () => neverSettles,
	}));
	t.true(error instanceof HTTPError);
	t.is(error?.data, undefined);
	t.true(Date.now() - start < 5000);
});

test.serial('totalTimeout is enforced after synchronous error JSON parsing', async t => {
	const originalPerformanceNow = globalThis.performance.now;
	let currentTime = 0;
	let didParse = false;
	globalThis.performance.now = () => currentTime;
	t.teardown(() => {
		globalThis.performance.now = originalPerformanceNow;
	});

	await t.throwsAsync(ky('https://example.com', {
		retry: 0,
		totalTimeout: 500,
		async fetch() {
			return Response.json({error: 'failure'}, {status: 500});
		},
		parseJson(text) {
			didParse = true;
			currentTime = 501;
			return JSON.parse(text);
		},
	}), {instanceOf: TimeoutError});

	t.true(didParse);
});

test.serial('totalTimeout is enforced after reading a plain-text error body', async t => {
	const originalPerformanceNow = globalThis.performance.now;
	let currentTime = 0;
	let didRead = false;
	globalThis.performance.now = () => currentTime;
	t.teardown(() => {
		globalThis.performance.now = originalPerformanceNow;
	});

	await t.throwsAsync(ky('https://example.com', {
		retry: 0,
		totalTimeout: 500,
		async fetch() {
			return new Response(new ReadableStream({
				pull(controller) {
					didRead = true;
					currentTime = 501;
					controller.enqueue(new TextEncoder().encode('failure'));
					controller.close();
				},
			}, {highWaterMark: 0}), {status: 500});
		},
	}), {instanceOf: TimeoutError});

	t.true(didRead);
});

test('HTTPError#data does not call parseJson for non-JSON responses', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(400).type('text/plain').send('plain text');
	});

	let didCallParseJson = false;
	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		retry: 0,
		parseJson() {
			didCallParseJson = true;
			return {shouldNot: 'run'};
		},
	}));

	t.false(didCallParseJson);
	t.is(error?.data, 'plain text');
});

test('HTTPError#data is available in beforeError hooks', async t => {
	const server = await createHttpTestServer(t);
	const body = {reason: 'bad request'};
	server.get('/', (_request, response) => {
		response.status(400).json(body);
	});

	let hookData: unknown;
	await t.throwsAsync(ky.get(server.url, {
		hooks: {
			beforeError: [
				({error}) => {
					if (isHTTPError(error)) {
						hookData = error.data;
					}

					return error;
				},
			],
		},
	}));
	t.deepEqual(hookData, body);
});

test('HTTPError#data handles non-standard JSON content types', async t => {
	const server = await createHttpTestServer(t);
	const body = {type: 'https://example.com/not-found', title: 'Not Found', status: 404};
	server.get('/', (_request, response) => {
		response.status(404).type('application/problem+json').send(JSON.stringify(body));
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url));
	t.deepEqual(error?.data, body);
});

test('HTTPError#data parses JSON for case-insensitive content types', async t => {
	const server = await createHttpTestServer(t);
	const body = {error: 'case-insensitive'};
	server.get('/', (_request, response) => {
		response.status(400).set('content-type', 'Application/JSON; Charset=UTF-8').send(JSON.stringify(body));
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.deepEqual(error?.data, body);
});

test('HTTPError#data does not parse non-JSON content types with json parameters', async t => {
	const server = await createHttpTestServer(t);
	const body = '{"error":"plain text"}';
	server.get('/', (_request, response) => {
		response.status(400).set('content-type', 'text/plain; note=json').send(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.is(error?.data, body);
});

test('HTTPError#data is text for JSON-like but non-JSON media types', async t => {
	const server = await createHttpTestServer(t);
	const body = '{"error":"sequence"}';
	server.get('/', (_request, response) => {
		response.status(400).set('content-type', 'application/json-seq').send(body);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.is(error?.data, body);
});

test('HTTPError#data is text for HTML error pages', async t => {
	const server = await createHttpTestServer(t);
	const html = '<html><body>Bad Gateway</body></html>';
	server.get('/', (_request, response) => {
		response.status(502).type('text/html').send(html);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.is(error?.data, html);
});

test('HTTPError#data is text when no content-type header', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.removeHeader('content-type');
		response.status(500).end('plain error');
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.is(error?.data, 'plain error');
});

for (const contentType of ['application/json', 'application/problem+json']) {
	test(`HTTPError#data decodes ${contentType} as UTF-8 regardless of charset`, async t => {
		const body = {error: 'café 日本語 🌍'};
		const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
			retry: 0,
			async fetch() {
				return new Response(JSON.stringify(body), {
					status: 400,
					headers: {'content-type': `${contentType}; charset=iso-8859-1`},
				});
			},
		}));

		t.deepEqual(error?.data, body);
	});
}

test('HTTPError#data decodes stream text using response charset when provided', async t => {
	const customFetch: typeof fetch = async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(Uint8Array.from([0x63, 0x61, 0x66, 0xE9]));
				controller.close();
			},
		});

		return new Response(body, {
			status: 500,
			headers: {'content-type': 'text/plain; charset=iso-8859-1'},
		});
	};

	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
		timeout: 500,
	}));
	t.is(error?.data, 'café');
});

test('HTTPError#data falls back to response.text() when response.body is null', async t => {
	const body = {error: 'streamless'};
	const customFetch: typeof fetch = async () => {
		const response = new Response(JSON.stringify(body), {
			status: 500,
			headers: {'content-type': 'application/json'},
		});

		Object.defineProperty(response, 'body', {
			get() {
				return null;
			},
		});

		return response;
	};

	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
	}));
	t.deepEqual(error?.data, body);
});

test('HTTPError#data is preserved for slow error bodies when timeout is disabled', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(500).type('application/json');
		response.write('{"error":"');
		setTimeout(() => {
			response.end('slow"}');
		}, 1100);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		retry: 0,
		timeout: false,
	}));
	t.deepEqual(error?.data, {error: 'slow'});
});

test('HTTPError#data is preserved for slow error bodies when timeout is greater than 1 second', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(500).type('application/json');
		response.write('{"error":"');
		setTimeout(() => {
			response.end('slow"}');
		}, 1100);
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {
		retry: 0,
		timeout: 2000,
	}));
	t.deepEqual(error?.data, {error: 'slow'});
});

test('response body is consumed after HTTPError is thrown', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(500).json({error: 'fail'});
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	t.true(error?.response.bodyUsed);
});

test('HTTPError response body readers throw after data is populated', async t => {
	const server = await createHttpTestServer(t);
	server.get('/', (_request, response) => {
		response.status(500).json({error: 'fail'});
	});

	const error = await t.throwsAsync<HTTPError>(ky.get(server.url, {retry: 0}));
	await t.throwsAsync(error!.response.json());
});

test('HTTPError does not hang on never-ending error response body when timeout is configured', async t => {
	const customFetch: typeof fetch = async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"error":"partial"'));
			},
		});

		return new Response(body, {
			status: 500,
			headers: {'content-type': 'application/json'},
		});
	};

	const start = Date.now();
	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
		timeout: 50,
	}));
	t.true(error instanceof HTTPError);
	t.is(error?.data, undefined);
	t.true(Date.now() - start < 2000);
});

test('HTTPError timeout path cancels never-ending stream reader', async t => {
	let didCancel = false;
	const customFetch: typeof fetch = async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"error":"partial"'));
			},
			cancel() {
				didCancel = true;
			},
		});

		return new Response(body, {
			status: 500,
			headers: {'content-type': 'application/json'},
		});
	};

	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
		timeout: 50,
	}));
	t.true(error instanceof HTTPError);
	t.is(error?.data, undefined);
	await new Promise(resolve => {
		setTimeout(resolve, 0);
	});
	t.true(didCancel);
});

test('HTTPError#data is undefined when error response body exceeds max size', async t => {
	const customFetch: typeof fetch = async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(11 * 1024 * 1024));
				controller.close();
			},
		});

		return new Response(body, {
			status: 500,
			headers: {'content-type': 'text/plain'},
		});
	};

	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
		timeout: 500,
	}));
	t.true(error instanceof HTTPError);
	t.is(error?.data, undefined);
});

test('HTTPError does not throw TypeError when error response stream is already locked', async t => {
	const customFetch: typeof fetch = async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"error":"locked"}'));
			},
		});

		return new Response(body, {
			status: 500,
			headers: {'content-type': 'application/json'},
		});
	};

	const error = await t.throwsAsync<HTTPError>(ky('https://example.com', {
		fetch: customFetch,
		retry: 0,
		timeout: false,
		hooks: {
			afterResponse: [
				({response}) => {
					void response.text();
					return response;
				},
			],
		},
	}));

	t.true(error instanceof HTTPError);
	t.is(error?.data, undefined);
});

test('never-ending error response body is bounded and retry proceeds', async t => {
	let requestCount = 0;

	const customFetch: typeof fetch = async () => {
		requestCount++;
		if (requestCount === 1) {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('{"error":"partial"'));
				},
			});

			return new Response(body, {
				status: 500,
				headers: {'content-type': 'application/json'},
			});
		}

		return new Response('ok');
	};

	const start = Date.now();
	const result = await ky('https://example.com', {
		fetch: customFetch,
		retry: {
			limit: 1,
			delay: () => 0,
		},
		timeout: 1000,
	}).text();
	t.is(result, 'ok');
	t.is(requestCount, 2);
	// The body read is bounded by the per-attempt timeout, so the retry proceeds within a reasonable time
	t.true(Date.now() - start < 3000);
});

for (const [contentType, expected] of [
	['application/json', {value: 1}],
	['application/json; charset=utf-8', {value: 1}],
	['application/problem+json', {value: 1}],
	['application/vnd.api+json', {value: 1}],
	['application/ld+json', {value: 1}],
	['text/json', {value: 1}],
	['application/merge-patch+json', {value: 1}],
	['text/plain', '{"value":1}'],
	['application/jsonx', '{"value":1}'],
	['application/notjson', '{"value":1}'],
	['application/octet-stream', '{"value":1}'],
	['json', '{"value":1}'],
	['/json', {value: 1}],
	['a/json', {value: 1}],
	['a.json', '{"value":1}'],
	['a+json', '{"value":1}'],
	['a-json', '{"value":1}'],
	['a/b.json', {value: 1}],
] as const) {
	test(`error data for a ${contentType} content type`, async t => {
		const error = (await t.throwsAsync(ky('https://example.com', {
			retry: {limit: 0},
			async fetch() {
				return new Response('{"value":1}', {status: 500, headers: {'content-type': contentType}});
			},
		}), {instanceOf: HTTPError}))!;

		t.deepEqual(error.data, expected);
	});
}

test('a hostile content type does not stall the error data path', async t => {
	// The content type is attacker-controlled. A backtracking matcher here would block the event loop for minutes on this input.
	const hostileContentType = `text/${'/'.repeat(200_000)}`;
	const start = Date.now();

	const error = (await t.throwsAsync(ky('https://example.com', {
		retry: {limit: 0},
		async fetch() {
			return new Response('{}', {status: 500, headers: {'content-type': hostileContentType}});
		},
	}), {instanceOf: HTTPError}))!;

	const elapsed = Date.now() - start;
	// The old matcher needs about 90 seconds on this input, so the bound is not close to the real cost.
	t.true(elapsed < 2000, `error data took ${elapsed}ms, expected under 2000ms`);
	t.is(error.data, '{}');
});

test('TimeoutError from the error data path reports the request that was sent', async t => {
	let sentRequest: Request | undefined;

	const error = (await t.throwsAsync(ky('https://example.com/?x=1', {
		retry: {limit: 1, delay: () => 0},
		totalTimeout: 300,
		async fetch(request) {
			sentRequest = request;
			return new Response(new ReadableStream({
				start(streamController) {
					streamController.enqueue(new TextEncoder().encode('{"partial":'));
				},
			}), {status: 500, headers: {'content-type': 'application/json'}});
		},
	}), {instanceOf: TimeoutError}))!;

	t.is(error.request, sentRequest);
});

test.serial('totalTimeout applies to a non-throwing throwHttpErrors predicate', async t => {
	const originalPerformanceNow = globalThis.performance.now;
	let currentTime = 0;
	globalThis.performance.now = () => currentTime;
	t.teardown(() => {
		globalThis.performance.now = originalPerformanceNow;
	});

	let cancelled = false;
	let beforeErrorCalls = 0;
	await t.throwsAsync(ky('https://example.com', {
		totalTimeout: 50,
		retry: 0,
		fetch: async () => new Response(new ReadableStream({
			cancel() {
				cancelled = true;
			},
		}), {status: 404}),
		throwHttpErrors() {
			currentTime = 51;
			return false;
		},
		hooks: {
			beforeError: [({error}) => {
				beforeErrorCalls++;
				return error;
			}],
		},
	}), {instanceOf: TimeoutError});

	t.true(cancelled);
	t.is(beforeErrorCalls, 1);
});

test('an abort from a non-throwing throwHttpErrors predicate rejects with its reason', async t => {
	const controller = new AbortController();
	const reason = new Error('cancelled by predicate');
	let cancelled = false;
	let beforeErrorCalls = 0;
	await t.throwsAsync(ky('https://example.com', {
		signal: controller.signal,
		retry: 0,
		fetch: async () => new Response(new ReadableStream({
			cancel() {
				cancelled = true;
			},
		}), {status: 404}),
		throwHttpErrors() {
			controller.abort(reason);
			return false;
		},
		hooks: {
			beforeError: [({error}) => {
				beforeErrorCalls++;
				return error;
			}],
		},
	}), {is: reason});

	t.true(cancelled);
	t.is(beforeErrorCalls, 1);
});

// A `throwHttpErrors` predicate ran inside the `if` condition, so a throw from it escaped before the body was read or released, leaving the caller with an error and no handle on the response to release it with.
test('a `throwHttpErrors` predicate that throws releases the response body', async t => {
	let release: () => void;
	// Awaiting the cancel itself, rather than a sleep, keeps this reliable on a loaded machine.
	const cancelled = new Promise<void>(resolve => {
		release = resolve;
	});
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('server error'));
		},
		cancel() {
			release!();
		},
	});

	const error = await t.throwsAsync(ky('https://example.com', {
		retry: 0,
		throwHttpErrors() {
			throw new Error('policy engine exploded');
		},
		fetch: async () => new Response(body, {status: 500}),
	}).text(), {message: 'policy engine exploded'});

	t.is(error?.message, 'policy engine exploded');
	await cancelled;
});

test('a `throwHttpErrors` predicate that throws is still seen by `beforeError`', async t => {
	const seen: unknown[] = [];
	const thrown = new Error('policy engine exploded');

	await t.throwsAsync(ky('https://example.com', {
		retry: 0,
		throwHttpErrors() {
			throw thrown;
		},
		fetch: async () => new Response('server error', {status: 500}),
		hooks: {
			beforeError: [({error}) => {
				seen.push(error);
			}],
		},
	}).text(), {message: 'policy engine exploded'});

	// The predicate's own error is what the hook sees, unchanged.
	t.deepEqual(seen, [thrown]);
});

test('an error JSON parse that times out still lets the retry go ahead', async t => {
	let requestCount = 0;
	const {promise: neverSettles} = Promise.withResolvers<never>();

	const text = await ky('https://example.com', {
		timeout: 200,
		retry: {limit: 1, delay: () => 0},
		parseJson: async () => neverSettles,
		async fetch() {
			requestCount++;
			return requestCount === 1
				? new Response('{"error":"slow parse"}', {status: 500, headers: {'content-type': 'application/json'}})
				: new Response('ok');
		},
	}).text();

	t.is(text, 'ok');
	t.is(requestCount, 2);
});

/*
Tracks the timers created until the test ends. A timer stops being active once it fires or is cleared.

The tests that use this are serial, and AVA runs serial tests before concurrent ones, so every tracked timer comes from the request under test or the test itself.
*/
const trackActiveTimers = (t: ExecutionContext) => {
	const originalSetTimeout = globalThis.setTimeout;
	const originalClearTimeout = globalThis.clearTimeout;
	const state = {
		createdCount: 0,
		active: new Set<unknown>(),
	};

	globalThis.setTimeout = ((handler: (...arguments_: unknown[]) => void, milliseconds?: number, ...arguments_: unknown[]) => {
		state.createdCount++;
		const timeoutId = originalSetTimeout((...handlerArguments: unknown[]) => {
			state.active.delete(timeoutId);
			handler(...handlerArguments);
		}, milliseconds, ...arguments_);
		state.active.add(timeoutId);
		return timeoutId;
	}) as typeof globalThis.setTimeout;

	globalThis.clearTimeout = ((timeoutId?: Parameters<typeof globalThis.clearTimeout>[0]) => {
		state.active.delete(timeoutId);
		originalClearTimeout(timeoutId);
	}) as typeof globalThis.clearTimeout;

	t.teardown(() => {
		globalThis.setTimeout = originalSetTimeout;
		globalThis.clearTimeout = originalClearTimeout;
	});

	return state;
};

const assertNoActiveTimers = async (t: ExecutionContext, timers: ReturnType<typeof trackActiveTimers>) => {
	// Some timers are cleared in a `finally` callback that runs a few microtasks after the request settles.
	await setImmediate();
	t.true(timers.createdCount > 0, 'the request should have created timers');
	t.is(timers.active.size, 0, `${timers.active.size} of ${timers.createdCount} timers are still active`);
};

const jsonErrorResponse = () => new Response('{"error":"failure"}', {status: 500, headers: {'content-type': 'application/json'}});

test.serial('no timer is left behind after an HTTPError with JSON data', async t => {
	const timers = trackActiveTimers(t);

	const error = await t.throwsAsync(ky('https://example.com', {
		retry: 0,
		fetch: async () => jsonErrorResponse(),
	}), {instanceOf: HTTPError});

	t.deepEqual(error?.data, {error: 'failure'});
	await assertNoActiveTimers(t, timers);
});

test.serial('no timer is left behind after hooks and a body read are raced against totalTimeout', async t => {
	const timers = trackActiveTimers(t);

	const text = await ky('https://example.com', {
		totalTimeout: 60_000,
		fetch: async () => new Response('ok'),
		hooks: {
			beforeRequest: [() => undefined],
			afterResponse: [() => undefined],
		},
	}).text();

	t.is(text, 'ok');
	await assertNoActiveTimers(t, timers);
});

test.serial('no timer is left behind after shouldRetry and beforeRetry are raced against totalTimeout', async t => {
	const timers = trackActiveTimers(t);
	let requestCount = 0;

	const text = await ky('https://example.com', {
		totalTimeout: 60_000,
		retry: {
			limit: 1,
			delay: () => 0,
			shouldRetry: () => true,
		},
		async fetch() {
			requestCount++;
			return requestCount === 1 ? jsonErrorResponse() : new Response('ok');
		},
		hooks: {
			beforeRetry: [() => undefined],
		},
	}).text();

	t.is(text, 'ok');
	t.is(requestCount, 2);
	await assertNoActiveTimers(t, timers);
});

test.serial('no timer is left behind after a user abort during the retry delay', async t => {
	const timers = trackActiveTimers(t);
	const controller = new AbortController();
	const reason = new Error('Cancelled during the delay');

	const error = await t.throwsAsync(ky('https://example.com', {
		signal: controller.signal,
		retry: {
			limit: 1,
			delay() {
				// `retry.delay` runs just before the wait starts, so this fires once Ky is waiting.
				setTimeout(() => {
					controller.abort(reason);
				}, 0);
				return 60_000;
			},
		},
		fetch: async () => jsonErrorResponse(),
	}));

	t.is(error, reason);
	await assertNoActiveTimers(t, timers);
});
