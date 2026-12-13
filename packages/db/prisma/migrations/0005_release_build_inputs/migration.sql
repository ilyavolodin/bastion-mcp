-- What a release rendered besides its items (host, marketplace metadata): a replay must not use today's values (25.4).
ALTER TABLE "marketplace_releases" ADD COLUMN "build_inputs" JSONB;
