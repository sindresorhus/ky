import {text} from 'node:stream/consumers';
import type {Request} from 'express';

export const parseJsonBody = async <T = any>(request: Request): Promise<T> => JSON.parse(await text(request)) as T;

export const parseRawBody = async (request: Request): Promise<string> => text(request);
