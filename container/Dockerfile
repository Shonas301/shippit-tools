# context is container/. `pnpm vendor` fills vendor/ first

# ddl-to-erd: static musl binary, same image its ci uses for the linux release
FROM quay.io/benz0li/ghc-musl:9.10.3@sha256:9efaccf71da1d9fc6838686525966da2a411d78a50c5c5d4308f98f7cb5f2ff9 AS ddl-to-erd
WORKDIR /src
COPY vendor/ddl-to-erd/ .
RUN echo 'executable-static: True' > cabal.project.local \
 && cabal update \
 && cabal build exe:ddl-to-erd --disable-tests \
 && cp "$(cabal list-bin --disable-tests ddl-to-erd)" /ddl-to-erd \
 && strip /ddl-to-erd \
 && printf 'create table t (id int);\n' | /ddl-to-erd | grep -q 'int id'

# runner: node strips the types off runner.ts, no build step
FROM node:24-alpine
COPY --from=ddl-to-erd /ddl-to-erd /usr/local/bin/ddl-to-erd
WORKDIR /app
COPY runner.ts .
USER node
ENV PORT=8080
EXPOSE 8080
CMD ["node", "runner.ts"]
