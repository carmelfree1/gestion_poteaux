-- Création de la base de l'application dans PostgreSQL.
-- À exécuter UNE fois, avec le super-utilisateur « postgres » :
--   & "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -h localhost -f tools\creer_base_postgres.sql
-- (psql demande le mot de passe de « postgres », celui choisi à l'installation de PostgreSQL)
--
-- 1) REMPLACEZ MOT_DE_PASSE_A_CHOISIR ci-dessous par un mot de passe fort (lettres et chiffres, sans apostrophe).
-- 2) Gardez-le : il va dans le fichier .env, dans DATABASE_URL.

CREATE ROLE poteaux WITH LOGIN PASSWORD 'MOT_DE_PASSE_A_CHOISIR';

-- Base de production et base de TEST (les tests vident la base de test : ne la confondez jamais avec l'autre)
CREATE DATABASE poteaux      OWNER poteaux ENCODING 'UTF8' TEMPLATE template0;
CREATE DATABASE poteaux_test OWNER poteaux ENCODING 'UTF8' TEMPLATE template0;
