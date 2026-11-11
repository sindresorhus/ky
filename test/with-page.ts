import {setTimeout as delay} from 'node:timers/promises';
import test from 'ava';
import {promiseWithTimeout} from './helpers/with-page.js';

test('promiseWithTimeout returns result when promise resolves in time', async t => {
	const result = await promiseWithTimeout(
		Promise.resolve('ok'),
		1000,
		'should not time out',
	);

	t.is(result, 'ok');
});

test('promiseWithTimeout preserves a rejected Error', async t => {
	const error = new Error('operation failed');

	await t.throwsAsync(promiseWithTimeout(Promise.reject(error), 1000, 'should not time out'), {is: error});
});

test('promiseWithTimeout converts a rejected non-Error to an Error', async t => {
	// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Verify the helper's existing normalization of non-Error rejections.
	const promise = Promise.reject('operation failed');

	await t.throwsAsync(promiseWithTimeout(promise, 1000, 'should not time out'), {instanceOf: Error, message: 'operation failed'});
});

test('promiseWithTimeout throws when promise does not resolve in time', async t => {
	const startTime = Date.now();

	const error = await t.throwsAsync(
		promiseWithTimeout(
			delay(100),
			10,
			'timed out',
		),
	);

	t.is(error?.message, 'timed out');
	t.true(Date.now() - startTime < 100);
});
