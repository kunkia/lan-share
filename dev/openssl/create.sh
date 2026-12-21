#!/bin/sh

cnf_dir='/mnt/openssl/'
certs_dir='/etc/ssl/certs/'
openssl req -config ${cnf_dir}lan-shareCA.cnf -new -x509 -days 1 -keyout ${certs_dir}lan-shareCA.key -out ${certs_dir}lan-shareCA.crt
openssl req -config ${cnf_dir}lan-shareCert.cnf -new -out /tmp/lan-share-dev.csr -keyout ${certs_dir}lan-share-dev.key
openssl x509 -req -in /tmp/lan-share-dev.csr -CA ${certs_dir}lan-shareCA.crt -CAkey ${certs_dir}lan-shareCA.key -CAcreateserial -extensions req_ext -extfile ${cnf_dir}lan-shareCert.cnf -sha512 -days 1 -out ${certs_dir}lan-share-dev.crt

exec "$@"
