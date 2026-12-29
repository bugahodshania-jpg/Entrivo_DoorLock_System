<?php

/**
 * Granted and denied access attempts per hour, for the Access Summary charts.
 * Counts every attempt, as the Reports Access Trend does.
 */
final class AccessHistory
{
    /** All users, or only $userId. Days are numbers such as 20261105. */
    public static function byHour(PDO $pdo, ?int $userId = null): array
    {
        $statement = $pdo->prepare(
            "SELECT
                DATE_FORMAT(access_timestamp, '%Y%m%d') AS access_day,
                HOUR(access_timestamp) AS access_hour,
                SUM(access_status = 'granted') AS granted,
                COUNT(*) AS total
             FROM access_log
             " . ($userId === null ? '' : 'WHERE user_id = :user_id') . "
             GROUP BY access_day, access_hour
             ORDER BY access_day, access_hour"
        );
        $statement->execute($userId === null ? [] : ['user_id' => $userId]);

        return array_map(
            static fn (array $row): array => [
                'day' => (int) $row['access_day'],
                'hour' => (int) $row['access_hour'],
                'granted' => (int) $row['granted'],
                'denied' => (int) $row['total'] - (int) $row['granted'],
            ],
            $statement->fetchAll(PDO::FETCH_ASSOC)
        );
    }
}
