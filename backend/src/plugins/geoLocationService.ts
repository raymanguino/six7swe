import fp from 'fastify-plugin';
import { FastifyInstance } from 'fastify';
import * as geoLocationService from '../db/api/geoLocation';

declare module 'fastify' {
  interface FastifyInstance {
    geoLocationService: typeof geoLocationService;
  }
}

async function geoLocationServicePlugin(fastify: FastifyInstance) {
  fastify.decorate('geoLocationService', geoLocationService);
}

export default fp(geoLocationServicePlugin, { name: 'geoLocationService' });
