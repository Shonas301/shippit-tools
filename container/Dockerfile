# context is container/. `pnpm vendor` fills vendor/ first

# ddl-to-erd: static musl binary, same image its ci uses for the linux release.
# -M64m is linked in: the heap stops there whatever the input. runner.ts sizes maxRuns against it
FROM quay.io/benz0li/ghc-musl:9.10.3@sha256:9efaccf71da1d9fc6838686525966da2a411d78a50c5c5d4308f98f7cb5f2ff9 AS ddl-to-erd
WORKDIR /src
COPY vendor/ddl-to-erd/ .
RUN printf 'executable-static: True\npackage ddl-to-erd\n  ghc-options: -with-rtsopts=-M64m\n' > cabal.project.local \
 && cabal update \
 && cabal build exe:ddl-to-erd --disable-tests \
 && cp "$(cabal list-bin --disable-tests ddl-to-erd)" /ddl-to-erd \
 && strip /ddl-to-erd \
 && printf 'create table t (id int);\n' | /ddl-to-erd | grep -q 'int id' \
 && /ddl-to-erd +RTS --info -RTS | grep -q '"-M64m"'

# runner: node strips the types off runner.ts, no build step.
# node:24-alpine, pinned to its multi-arch index (linux/amd64 included). bump: docker buildx imagetools inspect node:24-alpine
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
COPY --from=ddl-to-erd /ddl-to-erd /usr/local/bin/ddl-to-erd
WORKDIR /app
COPY runner.ts .
USER node
ENV PORT=8080
EXPOSE 8080
CMD ["node", "runner.ts"]
