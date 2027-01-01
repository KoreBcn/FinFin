BEGIN;

CREATE TABLE IF NOT EXISTS public.house_installments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entry_date date NOT NULL,
    amount numeric(14, 2) NOT NULL CHECK (amount <> 0),
    concept text NOT NULL,
    entry_type text NOT NULL DEFAULT 'regular'
        CHECK (entry_type IN ('regular', 'mortgage_component', 'initial_payment', 'interest', 'extra_installment', 'extra_loan', 'other')),
    inserted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.house_installments ADD COLUMN IF NOT EXISTS concept text;
UPDATE public.house_installments
SET concept = CASE WHEN amount > 0 THEN 'Bank installment' ELSE 'Interest / Adjustment' END
WHERE concept IS NULL;
ALTER TABLE public.house_installments ALTER COLUMN concept SET NOT NULL;
ALTER TABLE public.house_installments
    ADD COLUMN IF NOT EXISTS entry_type text NOT NULL DEFAULT 'regular'
    CHECK (entry_type IN ('regular', 'mortgage_component', 'initial_payment', 'interest', 'extra_installment', 'extra_loan', 'other'));
ALTER TABLE public.house_installments DROP CONSTRAINT IF EXISTS house_installments_entry_type_check;
ALTER TABLE public.house_installments ADD CONSTRAINT house_installments_entry_type_check
    CHECK (entry_type IN ('regular', 'mortgage_component', 'initial_payment', 'interest', 'extra_installment', 'extra_loan', 'other'));

CREATE INDEX IF NOT EXISTS house_installments_entry_date_idx
    ON public.house_installments (entry_date, id);

ALTER TABLE public.house_installments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.house_installments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.house_installments TO authenticated;

DROP POLICY IF EXISTS house_installments_authenticated_access ON public.house_installments;
CREATE POLICY house_installments_authenticated_access
    ON public.house_installments
    FOR ALL
    TO authenticated
    USING (true)
    WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.house_config (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    installment_concept text NOT NULL CHECK (length(btrim(installment_concept)) > 0),
    interest_concept text NOT NULL CHECK (length(btrim(interest_concept)) > 0),
    house_value bigint NOT NULL DEFAULT 6100000 CHECK (house_value > 0 AND house_value <= 9007199254740991),
    CHECK (position(lower(btrim(interest_concept)) in lower(btrim(installment_concept))) = 0)
);
ALTER TABLE public.house_config ADD COLUMN IF NOT EXISTS house_value bigint NOT NULL DEFAULT 6100000
    CHECK (house_value > 0 AND house_value <= 9007199254740991);

ALTER TABLE public.house_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.house_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.house_config TO authenticated;
GRANT UPDATE (house_value) ON public.house_config TO authenticated;

DROP POLICY IF EXISTS house_config_authenticated_read ON public.house_config;
CREATE POLICY house_config_authenticated_read
    ON public.house_config
    FOR SELECT
    TO authenticated
    USING (true);

DROP POLICY IF EXISTS house_config_authenticated_update ON public.house_config;
CREATE POLICY house_config_authenticated_update
    ON public.house_config
    FOR UPDATE
    TO authenticated
    USING (true)
    WITH CHECK (true);

COMMIT;
