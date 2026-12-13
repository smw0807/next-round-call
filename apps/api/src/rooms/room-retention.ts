// 마지막 방 활동과 방에 연결되지 않은 세션 발급 시각을 각각 기준으로 한다.
export const roomRetentionMs = 7 * 24 * 60 * 60 * 1000;
export const unusedSessionRetentionMs = 24 * 60 * 60 * 1000;
export const retentionSweepIntervalMs = 60 * 60 * 1000;
