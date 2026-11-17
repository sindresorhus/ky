import vm from 'node:vm';
import test, {type ExecutionContext} from 'ava';
import ky from '../source/index.js';
import {isRequestInstance} from '../source/utils/is.js';

// `@hono/node-server` replaces the global `Request` with a subclass by default, while `Request#clone()` still returns the runtime's own class.
const replaceGlobalRequest = (t: ExecutionContext) => {
	const OriginalRequest = globalThis.Request;
	globalThis.Request = class extends OriginalRequest {};
	t.teardown(() => {
		globalThis.Request = OriginalRequest;
	});
};

// The retry is sent with Ky's retry clone. Its signal must be Ky's fresh one: not aborted by the timeout, and aborted by the user. A clone's signal follows the original only until garbage collection, so the user abort is what proves the signal was replaced.
test.serial('retries after a timeout with a fresh signal when the global `Request` is a subclass', async t => {
	replaceGlobalRequest(t);

	const controller = new AbortController();
	const abortError = new Error('Aborted by the caller');
	const abortedStates: boolean[] = [];
	await t.throwsAsync(ky('https://example.com', {
		signal: controller.signal,
		timeout: 50,
		retry: {limit: 1, retryOnTimeout: true, delay: () => 0},
		async fetch(input) {
			const request = input as Request;
			abortedStates.push(request.signal.aborted);
			if (abortedStates.length > 1) {
				controller.abort(abortError);
				abortedStates.push(request.signal.aborted);
				throw request.signal.reason as Error;
			}

			// The first attempt hangs until the timeout aborts it.
			return new Promise((_resolve, reject) => {
				request.signal.addEventListener('abort', () => {
					reject(request.signal.reason as Error);
				});
			});
		},
	}).text(), {is: abortError});

	t.deepEqual(abortedStates, [false, false, true]);
});

test.serial('accepts a `Request` of the runtime\'s own class as input when the global `Request` is a subclass', async t => {
	replaceGlobalRequest(t);

	const fetch = async (request: RequestInfo | URL) => new Response((request as Request).headers.get('x-input'));

	t.is(await ky(new Request('https://example.com', {headers: {'x-input': 'kept'}}).clone(), {fetch}).text(), 'kept');

	// The input's signal is kept. It is aborted before the clone, since a clone's signal follows the original only until garbage collection.
	const abortError = new Error('Aborted by the caller');
	const abortedInput = new Request('https://example.com', {signal: AbortSignal.abort(abortError)}).clone();
	await t.throwsAsync(ky(abortedInput, {fetch}).text(), {is: abortError});
});

test.serial('accepts native clones without reading a Request superclass tag getter', async t => {
	const OriginalRequest = globalThis.Request;
	let tagReads = 0;
	class TaggedRequest extends OriginalRequest {
		readonly #tag = OriginalRequest.name;

		get [Symbol.toStringTag]() {
			tagReads++;
			return this.#tag;
		}
	}

	globalThis.Request = class extends TaggedRequest {};
	t.teardown(() => {
		globalThis.Request = OriginalRequest;
	});

	const url = 'https://example.com/';
	const fetch = async (request: RequestInfo | URL) => new Response((request as Request).url);
	const options = {fetch, retry: 0};
	const request = new Request(url);
	const clone = request.clone();
	t.false(clone instanceof Request);
	t.is(await ky(url, options).text(), url);
	t.is(await ky(request, options).text(), url);
	t.is(await ky(clone, options).text(), url);
	t.is(tagReads, 0);
});

// Jest runs modules in a `vm` context and gives them the global `Request` from the outer realm, so the base class must be found without comparing to this realm's `Function.prototype`.
test.serial('`isRequestInstance` works when the global `Request` is from another realm', t => {
	const OriginalRequest = globalThis.Request;
	const {BaseRequest, SubclassedRequest} = vm.runInNewContext(`
		class BaseRequest {}
		Object.defineProperty(BaseRequest.prototype, Symbol.toStringTag, {value: 'Request'});
		class SubclassedRequest extends BaseRequest {}
		({BaseRequest, SubclassedRequest});
	`) as {BaseRequest: typeof Request; SubclassedRequest: typeof Request};
	globalThis.Request = SubclassedRequest;
	t.teardown(() => {
		globalThis.Request = OriginalRequest;
	});

	const input = new BaseRequest('https://example.com');
	t.false(input instanceof globalThis.Request);
	t.true(isRequestInstance(input));
	t.false(isRequestInstance({[Symbol.toStringTag]: 'Request'}));
});

test.serial('rejects a response that shares a superclass with the global `Request`', async t => {
	const OriginalRequest = globalThis.Request;
	// `node-fetch` v3 uses a shared `Body` superclass for `Request` and `Response`.
	class Body {
		bodyUsed = false;
	}

	class PolyfillRequest extends Body {
		get [Symbol.toStringTag]() {
			return 'Request';
		}
	}
	class PolyfillResponse extends Body {}

	globalThis.Request = PolyfillRequest as unknown as typeof Request;
	t.teardown(() => {
		globalThis.Request = OriginalRequest;
	});

	await t.throwsAsync(ky(new PolyfillResponse() as unknown as Request), {
		instanceOf: TypeError,
		message: '`input` must be a string, URL, or Request',
	});
});
