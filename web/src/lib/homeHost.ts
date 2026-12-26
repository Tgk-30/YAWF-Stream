/** A name or address that only works at home. Nobody can get a certificate for
 * one, so a server there answers on plain HTTP. */
const HOME_HOST =
  /^(?:localhost|[^.:[\]]+|.+\.(?:local|lan|home|internal|home\.arpa)|(?:(?:127|10)\.\d+|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+|\[(?:::1|f[cd][\da-f:]+|fe80:[\da-f:]+)\])$/i;

export function isHomeHost(hostname: string): boolean {
  return HOME_HOST.test(hostname);
}
